'use client';

import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureResponse, CaptureRetrievalMethod } from '@/lib/capture-contract';
import {
  MAX_CAPTURE_FLOWS,
  buildNotificationTopics,
  extractExecutionPointer,
  extractHistoryLink,
  isGenesysId,
  isHistoryLinkLive,
  normalizeNotification,
  parseFlowIds,
  redactHistoryLinks,
  type ExecutionPointer,
  type HistoryLink,
} from '@/lib/notification-events';
import { CSRF_COOKIE, CSRF_HEADER } from '@/server/auth/cookies';

export type ConnectionState = 'idle' | 'connecting' | 'live' | 'stopping' | 'closed' | 'error';
export type ArchiveState =
  | 'queued'
  | 'retrieving'
  | 'archived'
  | 'no_history'
  | 'download_failed'
  | 'already_archived'
  | 'duplicate'
  | 'invalid';

export interface CapturedEvent {
  id: number;
  receivedAt: string;
  topicName: string;
  body: unknown;
  raw: unknown;
  pointer: ExecutionPointer | null;
  hasHistoryLink: boolean;
  archiveState: ArchiveState;
  retrievalMethod?: CaptureRetrievalMethod;
  bytes?: number;
  jobsStatusCode?: string | null;
  sessionId?: string;
}

export interface CaptureFlow {
  flowId: string;
  name: string | null;
}

export interface CaptureTotals {
  apiCalls: number;
  fetched: number;
  archived: number;
  noHistory: number;
  direct: number;
}

interface ChannelResponse {
  channelId: string;
  connectUri: string;
  expires: string | null;
  topics: string[];
}

export interface CaptureContextValue {
  flows: CaptureFlow[];
  flowError: string | null;
  error: string | null;
  connection: ConnectionState;
  /** Connecting, live or archiving on stop: the flow list cannot change. */
  locked: boolean;
  canStart: boolean;
  activeFlowCount: number;
  expires: string | null;
  lastActivity: string | null;
  events: CapturedEvent[];
  pendingCount: number;
  pendingLinkedCount: number;
  flushing: boolean;
  totals: CaptureTotals;
  flowName: (flowId: string) => string | null;
  addFlows: (candidates: string[], knownNames: ReadonlyMap<string, string>) => boolean;
  removeFlow: (flowId: string) => void;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  retryFailed: () => void;
  archiveNow: () => void;
  clearEvents: () => void;
}

const MAX_EVENTS = 500;
const JOBS_BATCH_SIZE = 10;
/** Executions with a history link cost no API call, so they only wait to coalesce a burst. */
const LINKED_FLUSH_MS = 1_000;
/** Executions without one wait for company, since a Jobs request costs the same for 1 id or 10. */
export const AUTO_FLUSH_MS = 30_000;
const EMPTY_TOTALS: CaptureTotals = {
  apiCalls: 0,
  fetched: 0,
  archived: 0,
  noHistory: 0,
  direct: 0,
};

const CaptureContext = createContext<CaptureContextValue | null>(null);

export function useCapture(): CaptureContextValue {
  const value = useContext(CaptureContext);
  if (!value) throw new Error('useCapture must be used inside CaptureProvider.');
  return value;
}

function csrfToken(): string | null {
  const prefix = `${CSRF_COOKIE}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return value ? decodeURIComponent(value.slice(prefix.length)) : null;
}

function responseError(
  body: { error?: { message?: string; nextAction?: string } } | null,
  status: number,
): string {
  const message = body?.error?.message ?? `Genesys returned HTTP ${status}.`;
  return body?.error?.nextAction ? `${message} ${body.error.nextAction}` : message;
}

/** The wire form of a pending execution: its pointer plus its link while the link is live. */
function attachHistoryLink(
  pointer: ExecutionPointer,
  links: Map<string, HistoryLink>,
  nowMs: number,
) {
  const link = links.get(pointer.executionId);
  if (!link || !isHistoryLinkLive(link, nowMs)) {
    links.delete(pointer.executionId);
    return pointer;
  }
  return { ...pointer, historyUri: link.uri, historyUriExpiresAtMs: link.expiresAtMs };
}

/**
 * Live capture for the whole signed-in app.
 *
 * It sits in the app layout, so the Notifications channel, the pending queue and the event log
 * survive moving between pages. Only closing or reloading the tab ends a capture, and anything
 * still pending is then handed to the server with keepalive requests.
 */
export function CaptureProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [flows, setFlows] = useState<CaptureFlow[]>([]);
  const [connection, setConnection] = useState<ConnectionState>('idle');
  const [activeTopics, setActiveTopics] = useState<string[]>([]);
  const [expires, setExpires] = useState<string | null>(null);
  const [events, setEvents] = useState<CapturedEvent[]>([]);
  const [lastActivity, setLastActivity] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingLinkedCount, setPendingLinkedCount] = useState(0);
  const [flushing, setFlushing] = useState(false);
  const [totals, setTotals] = useState<CaptureTotals>(EMPTY_TOTALS);
  const [error, setError] = useState<string | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  const channelAbortRef = useRef<AbortController | null>(null);
  const activeTopicsRef = useRef<string[]>([]);
  const pathnameRef = useRef(pathname);
  const sequenceRef = useRef(0);
  const stoppedRef = useRef(false);
  const failedRef = useRef(false);
  const seenExecutionIdsRef = useRef(new Set<string>());
  const pendingRef = useRef<ExecutionPointer[]>([]);
  const queuedAtRef = useRef(new Map<string, number>());
  // Pre-signed links stay in this ref, outside rendered state, and are attached only when posting.
  const historyLinksRef = useRef(new Map<string, HistoryLink>());
  const retryableRef = useRef(new Map<string, ExecutionPointer>());
  const flushInProgressRef = useRef(false);
  const flushRequestedRef = useRef(false);
  const flushAllRequestedRef = useRef(false);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const preview = useMemo(
    () => buildNotificationTopics({ flowIds: flows.map((flow) => flow.flowId) }),
    [flows],
  );
  const flowNames = useMemo(
    () => new Map(flows.map((flow) => [flow.flowId.toLowerCase(), flow.name])),
    [flows],
  );
  const locked = connection === 'connecting' || connection === 'live' || connection === 'stopping';

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      const capturing = socketRef.current !== null;
      const unarchived =
        pendingRef.current.length > 0 ||
        retryableRef.current.size > 0 ||
        flushInProgressRef.current;
      if (capturing || unarchived) event.preventDefault();
    };
    const archiveOnPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) persistPendingOnExit();
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    window.addEventListener('pagehide', archiveOnPageHide);

    return () => {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      window.removeEventListener('pagehide', archiveOnPageHide);
      stoppedRef.current = true;
      channelAbortRef.current?.abort();
      const socket = socketRef.current;
      if (socket?.readyState === WebSocket.OPEN && activeTopicsRef.current.length > 0) {
        socket.send(
          JSON.stringify({
            message: 'unsubscribe',
            topics: activeTopicsRef.current,
            correlationId: `leave-${Date.now()}`,
          }),
        );
      }
      socket?.close(1000, 'Page closed');
      persistPendingOnExit();
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (pingTimerRef.current) clearInterval(pingTimerRef.current);
    };
  }, []);

  function hasLiveLink(pointer: ExecutionPointer, nowMs: number): boolean {
    return isHistoryLinkLive(historyLinksRef.current.get(pointer.executionId), nowMs);
  }

  function withHistoryLink(pointer: ExecutionPointer) {
    return attachHistoryLink(pointer, historyLinksRef.current, Date.now());
  }

  function persistPendingOnExit() {
    const token = csrfToken();
    if (!token) return;

    const byExecution = new Map<string, ExecutionPointer>();
    for (const pointer of pendingRef.current) byExecution.set(pointer.executionId, pointer);
    for (const pointer of retryableRef.current.values()) {
      byExecution.set(pointer.executionId, pointer);
    }
    pendingRef.current = [];
    queuedAtRef.current.clear();
    retryableRef.current.clear();

    const nowMs = Date.now();
    const pointers = [...byExecution.values()].map((pointer) =>
      attachHistoryLink(pointer, historyLinksRef.current, nowMs),
    );
    historyLinksRef.current.clear();
    for (let start = 0; start < pointers.length; start += JOBS_BATCH_SIZE) {
      const batch = pointers.slice(start, start + JOBS_BATCH_SIZE);
      void fetch('/api/capture/executions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: token,
        },
        body: JSON.stringify({ executions: batch }),
        keepalive: true,
      }).catch(() => undefined);
    }
  }

  /** Re-render what the user is looking at once its data changed: a list, or that session. */
  function refreshAfterArchive(sessionIds: string[]) {
    const path = pathnameRef.current;
    const showsList = path === '/' || path === '/sessions';
    const showsArchivedSession = sessionIds.some((id) => path === `/sessions/${id}`);
    if (showsList || showsArchivedSession) router.refresh();
  }

  function addFlows(candidates: string[], knownNames: ReadonlyMap<string, string>): boolean {
    const normalized = parseFlowIds(candidates.join(','));
    if (normalized.length === 0) return false;

    const invalid = normalized.filter((flowId) => !isGenesysId(flowId));
    if (invalid.length > 0) {
      setFlowError(
        `${invalid.length} ${invalid.length === 1 ? 'entry is not a valid flow ID' : 'entries are not valid flow IDs'}.`,
      );
      return false;
    }

    const next = [...flows];
    const seen = new Set(flows.map((flow) => flow.flowId));
    for (const flowId of normalized) {
      if (!seen.has(flowId)) next.push({ flowId, name: knownNames.get(flowId) ?? null });
      seen.add(flowId);
    }
    if (next.length > MAX_CAPTURE_FLOWS) {
      setFlowError(`A capture can include up to ${MAX_CAPTURE_FLOWS} flows.`);
      return false;
    }
    setFlows(next);
    setFlowError(null);
    return true;
  }

  function removeFlow(flowId: string) {
    setFlows((current) => current.filter((flow) => flow.flowId !== flowId));
  }

  function oldestQueuedAt(nowMs: number): number {
    return Math.min(
      ...pendingRef.current.map((pointer) => queuedAtRef.current.get(pointer.executionId) ?? nowMs),
    );
  }

  function syncPendingCounts() {
    const nowMs = Date.now();
    setPendingCount(pendingRef.current.length);
    setPendingLinkedCount(
      pendingRef.current.filter((pointer) => hasLiveLink(pointer, nowMs)).length,
    );
  }

  function scheduleFlush() {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;
    if (pendingRef.current.length === 0) return;

    const nowMs = Date.now();
    const delay = pendingRef.current.some((pointer) => hasLiveLink(pointer, nowMs))
      ? LINKED_FLUSH_MS
      : Math.max(0, oldestQueuedAt(nowMs) + AUTO_FLUSH_MS - nowMs);
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      void flushPending();
    }, delay);
  }

  /** Linked executions are always due; the rest wait for a full Jobs batch or for 30 seconds. */
  function takeDueBatch(all: boolean): ExecutionPointer[] {
    const nowMs = Date.now();
    const pending = pendingRef.current;
    let batch = pending.filter((pointer) => hasLiveLink(pointer, nowMs)).slice(0, JOBS_BATCH_SIZE);
    if (batch.length === 0) {
      const due =
        all || pending.length >= JOBS_BATCH_SIZE || nowMs - oldestQueuedAt(nowMs) >= AUTO_FLUSH_MS;
      batch = due ? pending.slice(0, JOBS_BATCH_SIZE) : [];
    }

    const taken = new Set(batch.map((pointer) => pointer.executionId));
    pendingRef.current = pending.filter((pointer) => !taken.has(pointer.executionId));
    for (const executionId of taken) queuedAtRef.current.delete(executionId);
    return batch;
  }

  function addToPending(pointers: ExecutionPointer[]) {
    const nowMs = Date.now();
    const queued = new Set(pendingRef.current.map((pointer) => pointer.executionId));
    for (const pointer of pointers) {
      if (queued.has(pointer.executionId)) continue;
      queued.add(pointer.executionId);
      pendingRef.current.push(pointer);
      queuedAtRef.current.set(pointer.executionId, nowMs);
    }
    syncPendingCounts();
  }

  function updateEventStates(
    executionIds: Set<string>,
    update: Partial<Pick<CapturedEvent, 'archiveState' | 'bytes' | 'jobsStatusCode'>>,
  ) {
    setEvents((current) =>
      current.map((event) =>
        event.pointer && executionIds.has(event.pointer.executionId)
          ? { ...event, ...update }
          : event,
      ),
    );
  }

  async function postCaptureBatch(batch: ExecutionPointer[]): Promise<boolean> {
    const token = csrfToken();
    if (!token) {
      setError('The security token is missing. Reload the page before retrieving traces.');
      return false;
    }

    const executionIds = new Set(batch.map((pointer) => pointer.executionId));
    updateEventStates(executionIds, { archiveState: 'retrieving' });

    try {
      const response = await fetch('/api/capture/executions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: token,
        },
        body: JSON.stringify({ executions: batch.map(withHistoryLink) }),
        keepalive: true,
      });
      const body = (await response.json().catch(() => null)) as
        CaptureResponse | { error?: { message?: string; nextAction?: string } } | null;
      if (!response.ok) {
        throw new Error(
          responseError(
            body as { error?: { message?: string; nextAction?: string } },
            response.status,
          ),
        );
      }

      const capture = body as CaptureResponse;
      for (const executionId of executionIds) retryableRef.current.delete(executionId);
      for (const result of capture.results) {
        if (result.status !== 'download_failed') historyLinksRef.current.delete(result.executionId);
      }
      const resultByExecution = new Map(
        capture.results.map((result) => [result.executionId, result]),
      );
      setEvents((current) =>
        current.map((event) => {
          if (!event.pointer || !executionIds.has(event.pointer.executionId)) return event;
          const result = resultByExecution.get(event.pointer.executionId);
          if (!result) return { ...event, archiveState: 'download_failed' };
          const archiveState: ArchiveState =
            result.status === 'skipped_settled'
              ? 'already_archived'
              : result.status === 'skipped_duplicate'
                ? 'duplicate'
                : result.status;
          return {
            ...event,
            archiveState,
            retrievalMethod: result.retrievalMethod,
            bytes: result.bytes,
            jobsStatusCode: result.jobsStatusCode,
            sessionId: result.sessionId,
          };
        }),
      );
      setTotals((current) => ({
        apiCalls: current.apiCalls + capture.apiCalls,
        fetched: current.fetched + capture.metrics.fetched,
        archived: current.archived + capture.metrics.archived,
        noHistory: current.noHistory + capture.metrics.noHistory,
        direct: current.direct + capture.metrics.directDownloads,
      }));
      setError(
        capture.ok ? null : 'The traces were archived, but capture accounting could not be saved.',
      );
      const sessionIds = capture.results.flatMap((result) =>
        result.sessionId ? [result.sessionId] : [],
      );
      if (sessionIds.length > 0) refreshAfterArchive(sessionIds);
      return true;
    } catch (cause) {
      for (const pointer of batch) retryableRef.current.set(pointer.executionId, pointer);
      updateEventStates(executionIds, { archiveState: 'download_failed' });
      setError(cause instanceof Error ? cause.message : 'The trace batch could not be retrieved.');
      return false;
    }
  }

  async function flushPending(options: { all?: boolean } = {}) {
    if (flushInProgressRef.current) {
      flushRequestedRef.current = true;
      if (options.all) flushAllRequestedRef.current = true;
      return;
    }
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (pendingRef.current.length === 0) return;

    flushInProgressRef.current = true;
    setFlushing(true);
    try {
      for (;;) {
        const batch = takeDueBatch(Boolean(options.all));
        syncPendingCounts();
        if (batch.length === 0) break;
        const completed = await postCaptureBatch(batch);
        if (!completed) break;
      }
    } finally {
      flushInProgressRef.current = false;
      setFlushing(false);
    }

    const again = flushRequestedRef.current;
    const againAll = flushAllRequestedRef.current;
    flushRequestedRef.current = false;
    flushAllRequestedRef.current = false;
    if (again && pendingRef.current.length > 0) void flushPending({ all: againAll });
    else scheduleFlush();
  }

  function queueExecution(pointer: ExecutionPointer, link: HistoryLink | null) {
    const key = pointer.executionId.toLowerCase();
    if (seenExecutionIdsRef.current.has(key)) return false;
    seenExecutionIdsRef.current.add(key);
    if (link) historyLinksRef.current.set(pointer.executionId, link);
    addToPending([pointer]);

    const nowMs = Date.now();
    const linked = pendingRef.current.filter((pending) => hasLiveLink(pending, nowMs)).length;
    if (linked >= JOBS_BATCH_SIZE || pendingRef.current.length - linked >= JOBS_BATCH_SIZE) {
      void flushPending();
    } else {
      scheduleFlush();
    }
    return true;
  }

  async function start() {
    if (preview.errors.length > 0) {
      setFlowError(preview.errors.join(' '));
      return;
    }
    const token = csrfToken();
    if (!token) {
      setError('The security token is missing. Reload the page and try again.');
      return;
    }

    setConnection('connecting');
    setError(null);
    setFlowError(null);
    stoppedRef.current = false;
    failedRef.current = false;

    try {
      const controller = new AbortController();
      channelAbortRef.current = controller;
      const response = await fetch('/api/notifications/channel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: token,
        },
        body: JSON.stringify({ flowIds: preview.flowIds }),
        signal: controller.signal,
      });
      channelAbortRef.current = null;
      const body = (await response.json().catch(() => null)) as
        ChannelResponse | { error?: { message?: string; nextAction?: string } } | null;
      if (!response.ok) {
        throw new Error(
          responseError(
            body as { error?: { message?: string; nextAction?: string } },
            response.status,
          ),
        );
      }

      const channel = body as ChannelResponse;
      if (stoppedRef.current) return;
      activeTopicsRef.current = channel.topics;
      setActiveTopics(channel.topics);
      setExpires(channel.expires);

      const socket = new WebSocket(channel.connectUri);
      socketRef.current = socket;

      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            message: 'subscribe',
            topics: channel.topics,
            correlationId: `subscribe-${channel.channelId}`,
          }),
        );
        setLastActivity(new Date().toISOString());
        pingTimerRef.current = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ message: 'ping' }));
          }
        }, 60_000);
      };

      socket.onmessage = (message) => {
        const receivedAt = new Date().toISOString();
        setLastActivity(receivedAt);

        let parsed: unknown;
        try {
          parsed = JSON.parse(String(message.data));
        } catch {
          parsed = { unparsedMessage: String(message.data) };
        }

        const control =
          parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
        if (
          typeof control?.correlationId === 'string' &&
          control.correlationId.startsWith('subscribe-')
        ) {
          if (control.status === 'subscribed' && String(control.result) === '200') {
            setConnection('live');
            return;
          }
          if (control.status === 'error' || control.status === 'failed') {
            setConnection('error');
            setError(
              typeof control.message === 'string'
                ? control.message
                : 'Genesys rejected one or more flow subscriptions.',
            );
            failedRef.current = true;
            socket.close(1008, 'Subscription rejected');
            return;
          }
        }

        const normalized = normalizeNotification(parsed);
        if (normalized.topicName === 'channel.metadata') return;

        const pointer = extractExecutionPointer(normalized.body);
        const link = pointer ? extractHistoryLink(normalized.body, Date.parse(receivedAt)) : null;
        const queued = pointer ? queueExecution(pointer, link) : false;
        const shown = normalizeNotification(redactHistoryLinks(parsed));
        sequenceRef.current += 1;
        const captured: CapturedEvent = {
          id: sequenceRef.current,
          receivedAt,
          topicName: shown.topicName,
          body: shown.body,
          raw: shown.raw,
          pointer,
          hasHistoryLink: link !== null,
          archiveState: pointer ? (queued ? 'queued' : 'duplicate') : 'invalid',
        };
        setEvents((current) => [captured, ...current].slice(0, MAX_EVENTS));
      };

      socket.onerror = () => {
        setConnection('error');
        setError('The Genesys WebSocket reported a connection error.');
      };

      socket.onclose = (event) => {
        if (pingTimerRef.current) {
          clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }
        if (socketRef.current === socket) socketRef.current = null;
        if (failedRef.current) {
          setConnection('error');
          return;
        }
        if (stoppedRef.current) {
          setConnection('closed');
          return;
        }
        setConnection(event.wasClean ? 'closed' : 'error');
        if (!event.wasClean) {
          setError(
            `The live connection closed unexpectedly${event.code ? ` (code ${event.code})` : ''}. Start a new capture to reconnect.`,
          );
        }
      };
    } catch (cause) {
      channelAbortRef.current = null;
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        setConnection('closed');
        return;
      }
      setConnection('error');
      setError(cause instanceof Error ? cause.message : 'The capture could not be started.');
    }
  }

  async function stop() {
    const socket = socketRef.current;
    stoppedRef.current = true;
    failedRef.current = false;
    setConnection('stopping');
    channelAbortRef.current?.abort();
    channelAbortRef.current = null;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          message: 'unsubscribe',
          topics: activeTopics,
          correlationId: `unsubscribe-${Date.now()}`,
        }),
      );
    }
    socket?.close(1000, 'Stopped by user');
    socketRef.current = null;
    activeTopicsRef.current = [];
    if (pingTimerRef.current) {
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    await flushPending({ all: true });
    setConnection('closed');
  }

  function retryFailed() {
    const failed = events
      .filter((event) => event.archiveState === 'download_failed' && event.pointer)
      .map((event) => event.pointer as ExecutionPointer);
    if (failed.length === 0) return;

    for (const pointer of failed) retryableRef.current.delete(pointer.executionId);
    addToPending(failed);
    const retryIds = new Set(failed.map((pointer) => pointer.executionId));
    updateEventStates(retryIds, { archiveState: 'queued' });
    void flushPending({ all: true });
  }

  const value: CaptureContextValue = {
    flows,
    flowError,
    error,
    connection,
    locked,
    canStart: flows.length > 0 && preview.errors.length === 0,
    activeFlowCount: activeTopics.length,
    expires,
    lastActivity,
    events,
    pendingCount,
    pendingLinkedCount,
    flushing,
    totals,
    flowName: (flowId) => flowNames.get(flowId.toLowerCase()) ?? null,
    addFlows,
    removeFlow,
    start,
    stop,
    retryFailed,
    archiveNow: () => void flushPending({ all: true }),
    clearEvents: () => setEvents([]),
  };

  return <CaptureContext.Provider value={value}>{children}</CaptureContext.Provider>;
}
