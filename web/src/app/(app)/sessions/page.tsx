import Link from 'next/link';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { SessionsRefreshControl } from '@/components/sessions-refresh-control';
import { TechnicalAssets } from '@/components/technical-assets';
import {
  Card,
  Empty,
  Pill,
  ShortId,
  formatDateTime,
  outcomeTone,
  retrievalTone,
} from '@/components/ui';
import { mergeTurnSessions } from '@/lib/turn-evidence';
import { listSessions } from '@/server/db';
import { listTurnSessions } from '@/server/turns/store';

export const dynamic = 'force-dynamic';

const WINDOW_DAYS = 7;
const SESSION_LIMIT = 300;

export default async function SessionsPage() {
  const [stored, turnSessions] = await Promise.all([
    listSessions(WINDOW_DAYS, SESSION_LIMIT),
    listTurnSessions(WINDOW_DAYS, SESSION_LIMIT),
  ]);
  const sessions = mergeTurnSessions(
    stored,
    turnSessions.state === 'ready' ? turnSessions.data : [],
    SESSION_LIMIT,
  );

  return (
    <>
      <PageHeader
        title="Sessions"
        description={`AVA sessions from the last ${WINDOW_DAYS} days, newest first. Open one to see its conversation, tool calls and outcome.`}
        action={<SessionsRefreshControl />}
      />

      <div className="stack">
        <TechnicalAssets
          summary="Event-captured sessions start with a flow notification and inherit the retrieval outcome for that execution ID. Turn-metadata sessions come from the bot flow's reporting turns, which record every AVA session whether or not it reached the flow's exit."
          assets={[
            {
              name: 'Flow-instance event',
              role: 'Identifies the execution, flow and conversation that belong together, and carries a pre-signed link to the full history.',
              reference: 'v2.flows.instances.flow.{id} · executionHistoryUri',
            },
            {
              name: 'Jobs fallback',
              role: 'Only when the event link is missing or unusable: up to 10 execution IDs share one asynchronous request, and polling returns a result for each.',
              reference: 'POST /api/v2/flows/instances/jobs · GET …/jobs/{jobId}',
            },
            {
              name: 'Bot flow reporting turns',
              role: 'Each AVA turn with the customer input, the AVA prompts, the AVA name and version, and every tool call with its status and latency. Tool inputs and outputs are not included.',
              reference: 'GET /api/v2/analytics/botflows/{botFlowId}/divisions/reportingturns',
            },
          ]}
        />

        {turnSessions.state === 'unavailable' ? (
          <div className="timeline-notice is-warning">
            <strong>Some sessions are missing.</strong>
            Sessions known only from the hourly turn sweep will reappear once its store can be
            reached again.
          </div>
        ) : null}

        <Card title={`${sessions.length.toLocaleString()} sessions`}>
          {sessions.length > 0 ? (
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
                  {sessions.map((session) => (
                    <tr key={session.sessionId}>
                      <td>
                        <Link className="session-link" href={`/sessions/${session.sessionId}`}>
                          <strong>{session.flowName ?? 'AVA session'}</strong>
                          <ShortId id={session.sessionId} />
                        </Link>
                      </td>
                      <td>{formatDateTime(session.dateCreated)}</td>
                      <td>
                        <Pill tone={outcomeTone(session.botResultCategory)}>
                          {session.botResult ?? 'Unknown'}
                        </Pill>
                      </td>
                      <td className="num">{session.turnCount}</td>
                      <td className="num">{session.toolCallCount || '—'}</td>
                      <td>
                        {session.retrievalStatus === 'ARCHIVED' ? (
                          <Pill tone="good">Full trace</Pill>
                        ) : session.turnEvidence ? (
                          <Pill tone="info">Turn metadata</Pill>
                        ) : session.retrievalStatus === 'NO_HISTORY' ? (
                          <Pill tone="warn">No history</Pill>
                        ) : session.retrievalStatus ? (
                          <Pill tone={retrievalTone(session.retrievalStatus)}>Analytics only</Pill>
                        ) : (
                          <Pill tone="neutral">Pending</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTable>
          ) : (
            <Empty title="No sessions yet">
              <span>
                <Link href="/live">Start a live capture</Link> and complete one of its flows. The
                session appears here as soon as its trace is archived.
              </span>
            </Empty>
          )}
        </Card>
      </div>
    </>
  );
}
