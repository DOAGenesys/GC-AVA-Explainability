'use client';

import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { eventHighlights, parseFlowIds } from '@/lib/notification-events';
import {
  AUTO_FLUSH_MS,
  useCapture,
  type ArchiveState,
  type CapturedEvent,
  type ConnectionState,
} from './capture-provider';

interface FlowOption {
  flowId: string;
  name: string;
  flowType: string | null;
}

export function connectionLabel(state: ConnectionState): string {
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

export function archiveLabel(state: ArchiveState): string {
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

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

function clockLabel(value: string, withMilliseconds = false): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(withMilliseconds ? { fractionalSecondDigits: 3 as const } : {}),
  }).format(new Date(value));
}

function untilLabel(value: string): string {
  const date = new Date(value);
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { month: 'short', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function shortId(value: string): string {
  return `${value.slice(0, 8)}…${value.slice(-5)}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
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

/** Pick flows, start and stop capture, and see what the capture is doing, above the session list. */
export function CapturePanel({ flowOptions }: { flowOptions: FlowOption[] }) {
  const capture = useCapture();
  const [flowDraft, setFlowDraft] = useState('');
  const knownNames = useMemo(
    () => new Map(flowOptions.map((flow) => [flow.flowId.toLowerCase(), flow.name])),
    [flowOptions],
  );
  const selected = new Set(capture.flows.map((flow) => flow.flowId));
  const available = flowOptions.filter((flow) => !selected.has(flow.flowId.toLowerCase()));
  const { locked, connection, totals } = capture;
  const listening = locked && capture.expires !== null;
  const waitingForJobs = capture.pendingCount - capture.pendingLinkedCount;
  const retryable = capture.events.filter(
    (event) => event.archiveState === 'download_failed',
  ).length;
  const hasActivity = capture.events.length > 0 || totals.fetched > 0;

  function addDraft() {
    if (capture.addFlows(parseFlowIds(flowDraft), knownNames)) setFlowDraft('');
  }

  const scope = listening
    ? `Listening to ${plural(capture.activeFlowCount, 'flow')} until ${untilLabel(capture.expires!)}, on any page. A conversation appears below within seconds of its flow ending; Genesys sends nothing while it is still in progress.`
    : capture.flows.length > 0
      ? `${plural(capture.flows.length, 'flow')} selected.`
      : 'Pick the AVA flows to watch. Every execution that completes while capture runs is archived with its full trace.';

  return (
    <section className="capture-card" aria-labelledby="capture-heading">
      <header className="capture-card-head">
        <div>
          <h2 id="capture-heading">Live capture</h2>
          <p>{scope}</p>
        </div>
        <div className={`connection-badge is-${connection}`} role="status">
          <span aria-hidden="true" />
          {connectionLabel(connection)}
        </div>
      </header>

      {!locked ? (
        <div className="capture-picker">
          {flowOptions.length > 0 ? (
            <div className="known-flow-row">
              <label>
                <span>Known AVA flows</span>
                <select
                  value=""
                  onChange={(event) => capture.addFlows([event.target.value], knownNames)}
                >
                  <option value="">Add a flow…</option>
                  {available.map((flow) => (
                    <option key={flow.flowId} value={flow.flowId}>
                      {flow.name} · {flow.flowType ?? 'flow'}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={available.length === 0}
                onClick={() =>
                  capture.addFlows(
                    flowOptions.map((flow) => flow.flowId),
                    knownNames,
                  )
                }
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
                onChange={(event) => setFlowDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    addDraft();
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
              disabled={!flowDraft.trim()}
              onClick={addDraft}
            >
              <PlusIcon /> Add
            </button>
          </div>
        </div>
      ) : null}

      {capture.flows.length > 0 ? (
        <div className="flow-chip-list" aria-label={plural(capture.flows.length, 'selected flow')}>
          {capture.flows.map((flow) => (
            <div className="flow-chip" key={flow.flowId}>
              <span>
                <strong>{flow.name ?? 'Flow'}</strong>
                <code>{flow.flowId}</code>
              </span>
              {!locked ? (
                <button
                  type="button"
                  aria-label={`Remove ${flow.name ?? flow.flowId}`}
                  onClick={() => capture.removeFlow(flow.flowId)}
                >
                  ×
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {capture.flowError ? (
        <div className="live-error" role="alert">
          <strong>Check the flow list</strong>
          <span>{capture.flowError}</span>
        </div>
      ) : null}
      {capture.error ? (
        <div className="live-error" role="alert">
          <strong>Capture problem</strong>
          <span>{capture.error}</span>
        </div>
      ) : null}

      <div className="capture-actions">
        {locked ? (
          <button
            className="btn-live-secondary"
            type="button"
            disabled={connection === 'stopping'}
            onClick={() => void capture.stop()}
          >
            {connection === 'stopping' ? 'Archiving pending…' : 'Stop capture'}
          </button>
        ) : (
          <button
            className="btn-live-primary"
            type="button"
            disabled={!capture.canStart}
            onClick={() => void capture.start()}
          >
            <span className="live-button-dot" aria-hidden="true" />
            Start capture
          </button>
        )}
        {retryable > 0 ? (
          <button
            className="btn-live-secondary"
            type="button"
            disabled={capture.flushing}
            onClick={capture.retryFailed}
          >
            Retry {retryable} failed
          </button>
        ) : null}
        {waitingForJobs > 0 ? (
          <button
            className="btn-live-secondary"
            type="button"
            disabled={capture.flushing}
            onClick={capture.archiveNow}
          >
            Archive now
          </button>
        ) : null}
        {hasActivity ? <CaptureTally waitingForJobs={waitingForJobs} /> : null}
      </div>

      {capture.events.length > 0 ? <EventLog /> : null}
    </section>
  );
}

function CaptureTally({ waitingForJobs }: { waitingForJobs: number }) {
  const { totals, pendingCount } = useCapture();
  const parts = [
    `${totals.archived.toLocaleString()} archived${totals.direct > 0 ? ` (${totals.direct.toLocaleString()} via event link)` : ''}`,
    totals.noHistory > 0 ? `${totals.noHistory.toLocaleString()} without history` : null,
    pendingCount > 0
      ? waitingForJobs > 0
        ? `${pendingCount.toLocaleString()} pending, Jobs batch within ${AUTO_FLUSH_MS / 1000} s`
        : `${pendingCount.toLocaleString()} pending`
      : null,
    plural(totals.apiCalls, 'API call'),
  ].filter(Boolean);
  return (
    <span className="capture-tally" aria-live="polite">
      {parts.join(' · ')}
    </span>
  );
}

function EventLog() {
  const capture = useCapture();
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function copy(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(message);
    } catch {
      setNotice('Clipboard access was denied.');
    }
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 1800);
  }

  return (
    <details className="event-log">
      <summary>
        <span>
          <strong>Event log</strong>
          <small>
            {plural(capture.events.length, 'notification')}
            {capture.lastActivity ? ` · last at ${clockLabel(capture.lastActivity)}` : ''}
          </small>
        </span>
        <span className="disclosure-icon" aria-hidden="true">
          +
        </span>
      </summary>
      <div className="event-log-actions">
        <span aria-live="polite">{notice}</span>
        <button
          type="button"
          onClick={() =>
            void copy(
              pretty(capture.events.map((event) => event.raw)),
              `${plural(capture.events.length, 'event')} copied.`,
            )
          }
        >
          <CopyIcon /> Copy all
        </button>
        <button
          type="button"
          disabled={capture.pendingCount > 0 || capture.flushing}
          onClick={capture.clearEvents}
        >
          Clear
        </button>
      </div>
      <div className="event-list">
        {capture.events.map((event, index) => (
          <EventCard
            key={event.id}
            event={event}
            flowName={event.pointer ? capture.flowName(event.pointer.flowId) : null}
            newest={index === 0}
            onCopy={(value, message) => void copy(value, message)}
          />
        ))}
      </div>
    </details>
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
  flowName: string | null;
  newest: boolean;
  onCopy: (value: string, message: string) => void;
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
        <time dateTime={event.receivedAt}>{clockLabel(event.receivedAt, true)}</time>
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
