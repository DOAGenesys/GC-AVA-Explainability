'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureResponse, CaptureRetrievalMethod } from '@/lib/capture-contract';
import {
  MAX_CAPTURE_FLOWS,
  buildNotificationTopics,
  eventHighlights,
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

type ConnectionState = 'idle' | 'connecting' | 'live' | 'stopping' | 'closed' | 'error';
type ArchiveState =
  | 'queued'
  | 'retrieving'
  | 'archived'
  | 'no_history'
  | 'download_failed'
  | 'already_archived'
  | 'duplicate'
  | 'invalid';

interface CapturedEvent {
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

interface ChannelResponse {
  channelId: string;
  connectUri: string;
  expires: string | null;
  topics: string[];
}

interface CaptureTotals {
  apiCalls: number;
  fetched: number;
  archived: number;
  noHistory: number;
  direct: number;
}

interface FlowOption {
  flowId: string;
  name: string;
  flowType: string | null;
}

interface ReadySessionNotice {
  sessionId: string;
  executionId: string;
  flowId: string;
  conversationId: string;
}

const MAX_EVENTS = 500;
const JOBS_BATCH_SIZE = 10;
/** Executions with a history link cost no API call, so they only wait to coalesce a burst. */
const LINKED_FLUSH_MS = 1_000;
/** Executions without one wait for company, since a Jobs request costs the same for 1 id or 10. */
const AUTO_FLUSH_MS = 30_000;
const READY_SESSIONS_STORAGE_KEY = 'ava-ready-sessions-v1';
const EMPTY_TOTALS: CaptureTotals = {
  apiCalls: 0,
  fetched: 0,
  archived: 0,
  noHistory: 0,
  direct: 0,
};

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

function statusLabel(state: ConnectionState): string {
  switch (state) {
    case 'connecting':
      return 'Connecting';
    case 'live':
      return 'Live';
    case 'stopping':
      return 'Archiving pending';
    case 'closed':
      return 'Stopped';
    case 'error':
      return 'Connection error';
    default:
      return 'Not capturing';
  }
}

function archiveLabel(state: ArchiveState): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'retrieving':
      return 'Retrieving trace';
    case 'archived':
      return 'Archived';
    case 'no_history':
      return 'No history';
    case 'download_failed':
      return 'Retry available';
    case 'already_archived':
      return 'Already handled';
    case 'duplicate':
      return 'Duplicate ignored';
    default:
      return 'Invalid pointer';
  }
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

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

function timeLabel(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  }).format(new Date(value));
}

function shortId(value: string): string {
  return `${value.slice(0, 8)}…${value.slice(-5)}`;
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function NotificationStream({ flowOptions }: { flowOptions: FlowOption[] }) {
  const [flowIds, setFlowIds] = useState<string[]>([]);
  const [flowDraft, setFlowDraft] = useState('');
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
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [readySessions, setReadySessions] = useState<ReadySessionNotice[]>([]);

  const socketRef = useRef<WebSocket | null>(null);
  const channelAbortRef = useRef<AbortController | null>(null);
  const activeTopicsRef = useRef<string[]>([]);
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
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const optionById = useMemo(
    () => new Map(flowOptions.map((flow) => [flow.flowId.toLowerCase(), flow])),
    [flowOptions],
  );
  const preview = useMemo(() => buildNotificationTopics({ flowIds }), [flowIds]);
  const locked = connection === 'connecting' || connection === 'live' || connection === 'stopping';
  const retryable = events.filter((event) => event.archiveState === 'download_failed').length;

  useEffect(() => {
    const warnOnPending = (event: BeforeUnloadEvent) => {
      if (
        pendingRef.current.length === 0 &&
        retryableRef.current.size === 0 &&
        !flushInProgressRef.current
      )
        return;
      event.preventDefault();
    };
    const archiveOnPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) persistPendingOnExit();
    };
    window.addEventListener('beforeunload', warnOnPending);
    window.addEventListener('pagehide', archiveOnPageHide);

    return () => {
      window.removeEventListener('beforeunload', warnOnPending);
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
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (pingTimerRef.current) clearInterval(pingTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let restored: ReadySessionNotice[] = [];
    try {
      const stored = JSON.parse(
        sessionStorage.getItem(READY_SESSIONS_STORAGE_KEY) ?? '[]',
      ) as unknown;
      if (Array.isArray(stored)) {
        restored = stored
          .filter(
            (value): value is ReadySessionNotice =>
              value !== null &&
              typeof value === 'object' &&
              typeof (value as ReadySessionNotice).sessionId === 'string' &&
              typeof (value as ReadySessionNotice).executionId === 'string' &&
              typeof (value as ReadySessionNotice).flowId === 'string' &&
              typeof (value as ReadySessionNotice).conversationId === 'string',
          )
          .slice(0, 20);
      }
    } catch {
      sessionStorage.removeItem(READY_SESSIONS_STORAGE_KEY);
    }
    const restore = window.setTimeout(() => setReadySessions(restored), 0);
    return () => window.clearTimeout(restore);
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

  function addFlows(candidates: string[]) {
    const normalized = parseFlowIds(candidates.join(','));
    if (normalized.length === 0) return;

    const invalid = normalized.filter((flowId) => !isGenesysId(flowId));
    if (invalid.length > 0) {
      setFlowError(
        `${invalid.length} ${invalid.length === 1 ? 'entry is not a valid flow ID' : 'entries are not valid flow IDs'}.`,
      );
      return;
    }

    const next = [...flowIds];
    const seen = new Set(flowIds);
    for (const flowId of normalized) {
      if (!seen.has(flowId)) next.push(flowId);
      seen.add(flowId);
    }
    if (next.length > MAX_CAPTURE_FLOWS) {
      setFlowError(`A capture can include up to ${MAX_CAPTURE_FLOWS} flows.`);
      return;
    }
    setFlowIds(next);
    setFlowError(null);
    setFlowDraft('');
  }

  function removeFlow(flowId: string) {
    setFlowIds((current) => current.filter((candidate) => candidate !== flowId));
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
      const pointerByExecution = new Map(batch.map((pointer) => [pointer.executionId, pointer]));
      const newlyReady = capture.results.flatMap((result): ReadySessionNotice[] => {
        const pointer = pointerByExecution.get(result.executionId);
        return result.sessionId && pointer
          ? [
              {
                sessionId: result.sessionId,
                executionId: result.executionId,
                flowId: pointer.flowId,
                conversationId: pointer.conversationId,
              },
            ]
          : [];
      });
      if (newlyReady.length > 0) {
        setReadySessions((current) => {
          const bySession = new Map(
            [...newlyReady, ...current].map((session) => [session.sessionId, session]),
          );
          const next = [...bySession.values()].slice(0, 20);
          sessionStorage.setItem(READY_SESSIONS_STORAGE_KEY, JSON.stringify(next));
          return next;
        });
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

  async function startCapture() {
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

  async function stopCapture() {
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

  async function copy(value: string, notice: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice(notice);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopyNotice(null), 1800);
    } catch {
      setCopyNotice('Clipboard access was denied.');
    }
  }

  const listening = expires !== null && (connection === 'live' || connection === 'connecting');
  const waitingForJobs = pendingCount - pendingLinkedCount;

  return (
    <div className="live-console capture-console">
      <section className="subscription-builder flow-picker" aria-labelledby="flows-heading">
        <div className="builder-heading">
          <h2 id="flows-heading">Flows to capture</h2>
          <div className={`connection-badge is-${connection}`} role="status">
            <span aria-hidden="true" />
            {statusLabel(connection)}
          </div>
        </div>

        {flowOptions.length > 0 ? (
          <div className="known-flow-row">
            <label>
              <span>Add a known AVA flow</span>
              <select
                disabled={locked}
                value=""
                onChange={(event) => addFlows([event.target.value])}
              >
                <option value="">Select a flow…</option>
                {flowOptions
                  .filter((flow) => !flowIds.includes(flow.flowId.toLowerCase()))
                  .map((flow) => (
                    <option key={flow.flowId} value={flow.flowId}>
                      {flow.name} · {flow.flowType ?? 'flow'}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              disabled={locked || flowOptions.length === flowIds.length}
              onClick={() => addFlows(flowOptions.map((flow) => flow.flowId))}
            >
              Add all
            </button>
          </div>
        ) : null}

        <div className="flow-add-row">
          <label className="live-field flow-entry">
            <span>{flowOptions.length > 0 ? 'Or paste flow IDs' : 'Flow IDs'}</span>
            <textarea
              value={flowDraft}
              disabled={locked}
              onChange={(event) => setFlowDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  addFlows(parseFlowIds(flowDraft));
                }
              }}
              placeholder="One or more flow IDs, separated by commas or new lines"
              spellCheck={false}
              rows={1}
            />
          </label>
          <button
            className="btn-add-flow"
            type="button"
            disabled={locked || !flowDraft.trim()}
            onClick={() => addFlows(parseFlowIds(flowDraft))}
          >
            <PlusIcon /> Add
          </button>
        </div>

        {flowIds.length > 0 ? (
          <div className="flow-chip-list" aria-label={`${flowIds.length} selected flows`}>
            {flowIds.map((flowId) => {
              const option = optionById.get(flowId);
              return (
                <div className="flow-chip" key={flowId}>
                  <span>
                    <strong>{option?.name ?? 'Flow'}</strong>
                    <code>{flowId}</code>
                  </span>
                  <button
                    type="button"
                    disabled={locked}
                    aria-label={`Remove ${option?.name ?? flowId}`}
                    onClick={() => removeFlow(flowId)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}

        {flowError ? (
          <div className="live-error" role="alert">
            <strong>Check the flow list</strong>
            <span>{flowError}</span>
          </div>
        ) : null}
        {error ? (
          <div className="live-error" role="alert">
            <strong>Capture problem</strong>
            <span>{error}</span>
          </div>
        ) : null}

        <div className="subscription-actions capture-actions">
          {locked ? (
            <button
              className="btn-live-secondary"
              type="button"
              disabled={connection === 'stopping'}
              onClick={() => void stopCapture()}
            >
              {connection === 'stopping' ? 'Archiving pending…' : 'Stop capture'}
            </button>
          ) : (
            <button
              className="btn-live-primary"
              type="button"
              disabled={preview.errors.length > 0}
              onClick={startCapture}
            >
              <span className="live-button-dot" aria-hidden="true" />
              Start capture
            </button>
          )}
          <span className="capture-scope">
            {listening
              ? `Listening to ${activeTopics.length} ${activeTopics.length === 1 ? 'flow' : 'flows'} · channel open until ${new Date(expires).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
              : flowIds.length > 0
                ? `${flowIds.length} ${flowIds.length === 1 ? 'flow' : 'flows'} selected`
                : 'Add at least one flow to start'}
          </span>
        </div>
      </section>

      <section className="event-console capture-monitor" aria-labelledby="events-heading">
        <header className="event-console-head">
          <div>
            <h2 id="events-heading">Executions</h2>
            <p aria-live="polite">
              {copyNotice ??
                `${events.length.toLocaleString()} ${events.length === 1 ? 'event' : 'events'}${lastActivity ? ` · last activity ${timeLabel(lastActivity)}` : ''}`}
            </p>
          </div>
          <div className="event-actions">
            {retryable > 0 ? (
              <button type="button" disabled={flushing} onClick={retryFailed}>
                Retry {retryable} failed
              </button>
            ) : null}
            {waitingForJobs > 0 ? (
              <button
                type="button"
                disabled={flushing}
                onClick={() => void flushPending({ all: true })}
              >
                Archive now
              </button>
            ) : null}
            <button
              type="button"
              disabled={events.length === 0}
              onClick={() =>
                copy(pretty(events.map((event) => event.raw)), `${events.length} events copied.`)
              }
            >
              <CopyIcon /> Copy all
            </button>
            <button
              type="button"
              disabled={events.length === 0 || pendingCount > 0 || flushing}
              onClick={() => setEvents([])}
            >
              Clear
            </button>
          </div>
        </header>

        <div className="capture-metrics">
          <div>
            <span>Archived</span>
            <strong>{totals.archived}</strong>
            <small>{totals.direct} through the event link</small>
          </div>
          <div>
            <span>No history</span>
            <strong>{totals.noHistory}</strong>
            <small>Genesys kept no trace</small>
          </div>
          <div>
            <span>Pending</span>
            <strong>{pendingCount}</strong>
            <small>
              {pendingLinkedCount > 0 || (flushing && pendingCount === 0)
                ? 'Archiving now'
                : waitingForJobs > 0
                  ? `Jobs batch within ${AUTO_FLUSH_MS / 1000} seconds`
                  : 'Nothing waiting'}
            </small>
          </div>
          <div>
            <span>API calls</span>
            <strong>{totals.apiCalls}</strong>
            <small>
              {totals.fetched > 0
                ? `${(totals.apiCalls / totals.fetched).toFixed(2)} per execution`
                : 'None for event-link traces'}
            </small>
          </div>
        </div>

        {readySessions.length > 0 ? (
          <div className="session-ready-notice" role="status" aria-live="polite">
            <span className="session-ready-icon" aria-hidden="true">
              ✓
            </span>
            <strong>
              {readySessions.length === 1
                ? 'A new session is ready'
                : `${readySessions.length} new sessions are ready`}
            </strong>
            <Link href={`/sessions/${readySessions[0]!.sessionId}`}>Open latest</Link>
            <Link href="/sessions">All sessions</Link>
            <button
              type="button"
              aria-label="Dismiss session notification"
              onClick={() => {
                sessionStorage.removeItem(READY_SESSIONS_STORAGE_KEY);
                setReadySessions([]);
              }}
            >
              ×
            </button>
          </div>
        ) : null}

        {events.length === 0 ? (
          <div className="event-empty capture-empty">
            <span className={connection === 'live' ? 'radar is-live' : 'radar'} aria-hidden="true">
              <i />
            </span>
            <strong>{connection === 'live' ? 'Listening' : 'No executions yet'}</strong>
            <p>
              {connection === 'live'
                ? 'Complete one of the selected flows. Its execution appears here and is archived automatically.'
                : 'Add flows above and start a capture.'}
            </p>
          </div>
        ) : (
          <div className="event-list">
            {events.map((event, index) => (
              <EventCard
                key={event.id}
                event={event}
                flowName={
                  event.pointer
                    ? optionById.get(event.pointer.flowId.toLowerCase())?.name
                    : undefined
                }
                newest={index === 0}
                onCopy={(value, notice) => void copy(value, notice)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function retrievalNote(event: CapturedEvent): string {
  const via =
    event.retrievalMethod === 'event-uri'
      ? 'via event link'
      : event.retrievalMethod === 'jobs'
        ? 'via Jobs'
        : event.pointer && !event.hasHistoryLink
          ? 'no event link, Jobs fallback'
          : '';
  const size = event.bytes ? `${(event.bytes / 1024).toFixed(1)} KB` : '';
  return [size, via].filter(Boolean).join(' ');
}

function EventCard({
  event,
  flowName,
  newest,
  onCopy,
}: {
  event: CapturedEvent;
  flowName?: string;
  newest: boolean;
  onCopy: (value: string, notice: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const highlights = open ? eventHighlights(event.body) : [];
  const note = retrievalNote(event);

  return (
    <article className={newest ? 'event-card is-newest' : 'event-card'}>
      <div className="event-card-head">
        <div className="event-title">
          <strong>{flowName ?? (event.pointer ? 'Flow execution' : event.topicName)}</strong>
          <code>
            {event.pointer ? `Execution ${shortId(event.pointer.executionId)}` : 'Not an execution'}
            {note ? ` · ${note}` : ''}
          </code>
        </div>
        <span className={`archive-badge is-${event.archiveState}`}>
          {event.archiveState === 'retrieving' ? <i aria-hidden="true" /> : null}
          {archiveLabel(event.archiveState)}
        </span>
        {event.sessionId ? (
          <Link className="event-open-session" href={`/sessions/${event.sessionId}`}>
            Open session →
          </Link>
        ) : null}
        <time dateTime={event.receivedAt}>{timeLabel(event.receivedAt)}</time>
      </div>

      <details
        className="event-json"
        open={open}
        onToggle={(toggle) => setOpen(toggle.currentTarget.open)}
      >
        <summary>
          <span>Event details</span>
          <span className="disclosure-icon" aria-hidden="true">
            +
          </span>
        </summary>
        <div className="event-highlights">
          {highlights.map((entry) => (
            <button
              type="button"
              key={`${entry.key}-${entry.value}`}
              title={`Copy ${entry.key}`}
              onClick={() => onCopy(entry.value, `${entry.key} copied.`)}
            >
              <span>{entry.key}</span>
              <code>{entry.value}</code>
              <CopyIcon />
            </button>
          ))}
          <button
            type="button"
            className="copy-event"
            onClick={() => onCopy(pretty(event.raw), 'Event JSON copied.')}
          >
            <CopyIcon /> Copy JSON
          </button>
        </div>
        {open ? <pre tabIndex={0}>{pretty(event.raw)}</pre> : null}
      </details>
    </article>
  );
}
