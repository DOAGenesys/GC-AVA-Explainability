import { Fragment } from 'react';
import { LocalTime } from './local-time';
import { Empty, Pill, formatMs } from './ui';
import { isToolFailure, type TurnSession, type TurnToolCall } from '@/lib/turn-evidence';

function Message({
  kind,
  text,
  at,
  result,
}: {
  kind: 'customer' | 'ava';
  text: string;
  at: string | null;
  result?: string | null;
}) {
  const isCustomer = kind === 'customer';
  return (
    <article className={`conversation-event message-event ${kind}`}>
      <div className="event-rail" aria-hidden="true">
        <span className="event-avatar">{isCustomer ? 'C' : 'A'}</span>
      </div>
      <div className="message-wrap">
        <div className="message-meta">
          <strong>{isCustomer ? 'Customer' : 'AVA'}</strong>
          {result ? <Pill tone="neutral">{result}</Pill> : null}
          {at ? <LocalTime value={at} format="time" /> : null}
        </div>
        <div className="message-bubble">{text}</div>
      </div>
    </article>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  if (value == null || value === '') return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function ToolCallEvent({ call }: { call: TurnToolCall }) {
  const failed = isToolFailure(call);
  return (
    <article className="conversation-event tool-event">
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
            <span className="tool-kicker">AVA tool call</span>
            <strong>{call.toolName}</strong>
          </span>
          <span className="tool-summary-meta">
            <Pill tone={failed ? 'bad' : call.status ? 'good' : 'neutral'}>
              {call.status ?? 'Status unknown'}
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
          <dl className="turn-tool-facts">
            <Fact label="Tool type" value={call.toolType} />
            <Fact label="Origin" value={call.origin} />
            <Fact
              label="Invoked"
              value={
                call.dateInvoked ? <LocalTime value={call.dateInvoked} format="time-ms" /> : null
              }
            />
            <Fact label="Tool ID" value={call.toolId} />
            <Fact label="Target" value={call.targetId} />
            <Fact label="Error" value={call.errorText} />
            <Fact label="Knowledge" value={call.knowledge?.knowledgeName ?? null} />
            <Fact label="Retrieval" value={call.knowledge?.retrievalStatus ?? null} />
            <Fact label="Answer" value={call.knowledge?.answerGenerationStatus ?? null} />
          </dl>
          <p className="tool-path">
            Reporting turns record that the call happened and how it ended. The inputs the AVA chose
            and the outputs returned exist only in execution history.
          </p>
        </div>
      </details>
    </article>
  );
}

/** One session from reporting turns as a conversation: customer input, tool calls, AVA prompts. */
export function TurnEvidenceView({ session }: { session: TurnSession }) {
  if (session.turns.length === 0) {
    return <Empty title="No turns stored for this session" />;
  }

  return (
    <div className="conversation-pane">
      {session.turnsTruncated ? (
        <div className="timeline-notice is-warning">
          <strong>Older turns were not stored.</strong>
          This session exceeded the per-session storage budget, so only its most recent turns are
          shown.
        </div>
      ) : null}

      <div className="conversation-stream">
        {session.turns.map((turn) => (
          <Fragment key={turn.key}>
            {turn.userInput ? (
              <Message kind="customer" text={turn.userInput} at={turn.dateCreated} />
            ) : null}
            {turn.toolCalls.map((call, callIndex) => (
              <ToolCallEvent key={`${turn.key}:${callIndex}`} call={call} />
            ))}
            {turn.botPrompts.map((prompt, promptIndex) => (
              <Message
                key={`${turn.key}:prompt:${promptIndex}`}
                kind="ava"
                text={prompt}
                at={turn.dateCompleted ?? turn.dateCreated}
                result={promptIndex === turn.botPrompts.length - 1 ? turn.result : null}
              />
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
