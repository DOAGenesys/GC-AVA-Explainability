'use client';

import Link from 'next/link';
import { useCapture, type ArchiveState } from './capture-provider';
import { DataTable } from './data-table';
import { LocalTime } from './local-time';
import { Empty, Pill, ShortId, outcomeTone, retrievalTone } from './ui';

export interface SessionListItem {
  sessionId: string;
  executionId: string | null;
  flowName: string | null;
  dateCreated: string | null;
  botResult: string | null;
  botResultCategory: string | null;
  turnCount: number;
  toolCallCount: number;
  toolFailureCount: number;
  retrievalStatus: string | null;
  turnEvidence: boolean;
}

interface InFlightRow {
  executionId: string;
  flowName: string | null;
  receivedAt: string;
  archiveState: ArchiveState;
  sessionId: string | undefined;
}

const IN_FLIGHT_STATES = new Set<ArchiveState>([
  'queued',
  'retrieving',
  'download_failed',
  'archived',
  'no_history',
]);

function inFlightLabel(state: ArchiveState): string {
  switch (state) {
    case 'download_failed':
      return 'Retry needed';
    case 'archived':
      return 'Full trace';
    case 'no_history':
      return 'No history';
    default:
      return 'Archiving…';
  }
}

function ToolCount({ calls, failures }: { calls: number; failures: number }) {
  if (calls === 0) return <>—</>;
  return (
    <>
      {calls.toLocaleString()}
      {failures > 0 ? <span className="tool-failures"> · {failures} failed</span> : null}
    </>
  );
}

function Evidence({ session }: { session: SessionListItem }) {
  if (session.retrievalStatus === 'ARCHIVED') return <Pill tone="good">Full trace</Pill>;
  if (session.turnEvidence) return <Pill tone="info">Turn metadata</Pill>;
  if (session.retrievalStatus === 'NO_HISTORY') return <Pill tone="warn">No history</Pill>;
  if (session.retrievalStatus) {
    return <Pill tone={retrievalTone(session.retrievalStatus)}>Analytics only</Pill>;
  }
  return <Pill tone="neutral">Pending</Pill>;
}

/**
 * Stored sessions plus the executions this browser is capturing right now.
 *
 * An execution appears the moment its notification arrives and links to its session once the
 * trace is archived, so nothing waits for the next refresh to become visible.
 */
export function SessionsTable({ sessions }: { sessions: SessionListItem[] }) {
  const capture = useCapture();
  const listedSessions = new Set(sessions.map((session) => session.sessionId));
  const listedExecutions = new Set(
    sessions.flatMap((session) => (session.executionId ? [session.executionId] : [])),
  );

  const capturedSessions = new Set<string>();
  const inFlight: InFlightRow[] = [];
  const seen = new Set<string>();
  for (const event of capture.events) {
    if (!event.pointer || !IN_FLIGHT_STATES.has(event.archiveState)) continue;
    const { executionId, flowId } = event.pointer;
    if (event.sessionId) capturedSessions.add(event.sessionId);
    if (seen.has(executionId)) continue;
    seen.add(executionId);
    if (listedExecutions.has(executionId)) continue;
    if (event.sessionId && listedSessions.has(event.sessionId)) continue;
    inFlight.push({
      executionId,
      flowName: capture.flowName(flowId),
      receivedAt: event.receivedAt,
      archiveState: event.archiveState,
      sessionId: event.sessionId,
    });
  }

  const total = sessions.length + inFlight.length;
  const capturing = capture.connection === 'live' || capture.connection === 'connecting';

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>{total === 1 ? '1 session' : `${total.toLocaleString()} sessions`}</h2>
          <p>Last 7 days, newest first. Open a session for its conversation and tool calls.</p>
        </div>
      </header>

      {total === 0 ? (
        <Empty title={capturing ? 'Listening for executions' : 'No sessions yet'}>
          {capturing
            ? 'Complete one of the selected flows. Its session appears here within seconds.'
            : 'Start a live capture above and complete one of its flows.'}
        </Empty>
      ) : (
        <DataTable label="AVA sessions">
          <table>
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Started</th>
                <th scope="col">Outcome</th>
                <th scope="col" className="num">
                  Turns
                </th>
                <th scope="col" className="num">
                  Tool calls
                </th>
                <th scope="col">Evidence</th>
              </tr>
            </thead>
            <tbody>
              {inFlight.map((row) => (
                <tr key={`live:${row.executionId}`} className="is-in-flight">
                  <td>
                    {row.sessionId ? (
                      <Link className="session-link" href={`/sessions/${row.sessionId}`}>
                        <strong>{row.flowName ?? 'AVA session'}</strong>
                        <ShortId id={row.sessionId} />
                      </Link>
                    ) : (
                      <span className="session-link">
                        <strong>{row.flowName ?? 'AVA session'}</strong>
                        <ShortId id={row.executionId} />
                      </span>
                    )}
                  </td>
                  <td>
                    <LocalTime value={row.receivedAt} />
                  </td>
                  <td>—</td>
                  <td className="num">—</td>
                  <td className="num">—</td>
                  <td>
                    <span className={`archive-badge is-${row.archiveState}`}>
                      {row.archiveState === 'queued' || row.archiveState === 'retrieving' ? (
                        <i aria-hidden="true" />
                      ) : null}
                      {inFlightLabel(row.archiveState)}
                    </span>
                  </td>
                </tr>
              ))}
              {sessions.map((session) => (
                <tr key={session.sessionId}>
                  <td>
                    <Link className="session-link" href={`/sessions/${session.sessionId}`}>
                      <strong>
                        {session.flowName ?? 'AVA session'}
                        {capturedSessions.has(session.sessionId) ? (
                          <span className="new-badge">New</span>
                        ) : null}
                      </strong>
                      <ShortId id={session.sessionId} />
                    </Link>
                  </td>
                  <td>
                    <LocalTime value={session.dateCreated} />
                  </td>
                  <td>
                    <Pill tone={outcomeTone(session.botResultCategory)}>
                      {session.botResult ?? 'Unknown'}
                    </Pill>
                  </td>
                  <td className="num">{session.turnCount || '—'}</td>
                  <td className="num">
                    <ToolCount calls={session.toolCallCount} failures={session.toolFailureCount} />
                  </td>
                  <td>
                    <Evidence session={session} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTable>
      )}
    </section>
  );
}
