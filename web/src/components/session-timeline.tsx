import { LocalTime } from './local-time';
import { ToolCallBlock } from './trace';
import { Empty, Pill, formatMs } from './ui';
import type { SessionTimeline, SessionTimelineEvent } from '@/lib/session-timeline';
import type { ToolCall } from '@/server/genesys/ava';

type ToolPlacement = 'conversation' | 'unplaced' | 'flow';

const TOOL_KICKER: Record<ToolPlacement, string> = {
  conversation: 'AVA tool call',
  unplaced: 'Not linked to a message',
  flow: 'Flow action',
};

function MessageEvent({
  event,
}: {
  event: Extract<SessionTimelineEvent, { kind: 'customer' | 'ava' }>;
}) {
  const isCustomer = event.kind === 'customer';
  return (
    <article className={`conversation-event message-event ${event.kind}`}>
      <div className="event-rail" aria-hidden="true">
        <span className="event-avatar">{isCustomer ? 'C' : 'A'}</span>
      </div>
      <div className="message-wrap">
        <div className="message-meta">
          <strong>{isCustomer ? 'Customer' : 'AVA'}</strong>
          {event.at ? <LocalTime value={event.at} format="time" /> : null}
        </div>
        <div className="message-bubble">{event.text}</div>
      </div>
    </article>
  );
}

function ToolEvent({ call, placement }: { call: ToolCall; placement: ToolPlacement }) {
  return (
    <article
      className={`conversation-event tool-event${placement === 'conversation' ? '' : ' is-unplaced'}`}
    >
      <div className="event-rail" aria-hidden="true">
        <span className="tool-node">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M14.7 6.3a4 4 0 0 0-5 5L4 17a2.1 2.1 0 0 0 3 3l5.7-5.7a4 4 0 0 0 5-5l-2.4 2.4-3-3 2.4-2.4Z" />
          </svg>
        </span>
      </div>
      <details className="tool-card">
        <summary>
          <span className="tool-summary-copy">
            <span className="tool-kicker">{TOOL_KICKER[placement]}</span>
            <strong>{call.toolName}</strong>
          </span>
          <span className="tool-summary-meta">
            <Pill tone={call.succeeded ? 'good' : 'bad'}>
              {call.succeeded ? 'Success' : 'Failure'}
            </Pill>
            {call.latencyMs != null ? (
              <span className="mono-id">{formatMs(call.latencyMs)}</span>
            ) : null}
            <span className="disclosure-icon" aria-hidden="true">
              +
            </span>
          </span>
        </summary>
        <div className="tool-detail">
          <ToolCallBlock call={call} showName={false} />
        </div>
      </details>
    </article>
  );
}

export function SessionTimelineView({ timeline }: { timeline: SessionTimeline }) {
  if (timeline.events.length === 0) {
    return (
      <Empty title="No conversation yet">
        Genesys has not returned an execution history for this session.
      </Empty>
    );
  }

  return (
    <div className="conversation-pane">
      {timeline.truncated ? (
        <div className="timeline-notice is-warning">
          <strong>The execution trace is partial.</strong>
          Tool calls are shown where the trace proves they occurred; missing activity remains
          unknown.
        </div>
      ) : null}
      <div className="conversation-stream">
        {timeline.events.map((event) =>
          event.kind === 'tool' ? (
            <ToolEvent key={event.id} call={event.call} placement="conversation" />
          ) : (
            <MessageEvent key={event.id} event={event} />
          ),
        )}
      </div>

      {timeline.unplacedTools.length > 0 ? (
        <details className="timeline-appendix">
          <summary>
            <span>
              <strong>AVA tool calls not linked to a message</strong>
              <small>
                The trace proves these calls happened, but not which customer message triggered
                them.
              </small>
            </span>
            <Pill tone="warn">{timeline.unplacedTools.length}</Pill>
          </summary>
          <div className="appendix-body">
            {timeline.unplacedTools.map((call) => (
              <ToolEvent key={`unplaced:${call.ordinal}`} call={call} placement="unplaced" />
            ))}
          </div>
        </details>
      ) : null}

      {timeline.flowTools.length > 0 ? (
        <details className="timeline-appendix">
          <summary>
            <span>
              <strong>Flow actions</strong>
              <small>
                Authored in the surrounding Architect flow, not selected by the AVA model.
              </small>
            </span>
            <Pill tone="info">{timeline.flowTools.length}</Pill>
          </summary>
          <div className="appendix-body">
            {timeline.flowTools.map((call) => (
              <ToolEvent key={`flow:${call.ordinal}`} call={call} placement="flow" />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
