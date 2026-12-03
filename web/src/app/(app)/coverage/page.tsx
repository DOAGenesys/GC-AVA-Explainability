import Link from 'next/link';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { TechnicalAssets } from '@/components/technical-assets';
import { Card, Empty, Kpi, Pill, ShortId, formatDateTime, formatPercent } from '@/components/ui';
import { summarizeSweep } from '@/lib/turn-evidence';
import { getCaptureCoverage, listArchivedConversationIds } from '@/server/db';
import { listSweepStatus, listTurnSessions } from '@/server/turns/store';

export const dynamic = 'force-dynamic';

const WINDOW_DAYS = 7;
const SWEEP_SESSION_LIMIT = 2000;

async function loadSweepCoverage() {
  const [sessions, status] = await Promise.all([
    listTurnSessions(WINDOW_DAYS, SWEEP_SESSION_LIMIT),
    listSweepStatus(),
  ]);
  if (sessions.state === 'not-configured' || status.state === 'not-configured') {
    return { state: 'not-configured' } as const;
  }
  if (sessions.state !== 'ready' || status.state !== 'ready') {
    return { state: 'unavailable' } as const;
  }
  const conversationIds = sessions.data
    .map((session) => session.conversationId)
    .filter((id): id is string => id !== null);
  const archived = await listArchivedConversationIds(conversationIds);
  return {
    state: 'ready',
    summary: summarizeSweep(sessions.data, status.data, archived),
    flows: status.data,
  } as const;
}

export default async function CoveragePage() {
  const [report, sweep] = await Promise.all([getCaptureCoverage(WINDOW_DAYS), loadSweepCoverage()]);
  const archiveRate = report.observed > 0 ? report.archived / report.observed : null;

  return (
    <>
      <PageHeader
        title="Capture coverage"
        description={`What happened to every execution seen while a live capture was open in the last ${WINDOW_DAYS} days, and what the hourly turn sweep recorded without a browser.`}
      />

      <div className="stack">
        <TechnicalAssets
          summary="Coverage compares flow-instance events received through active notification topics with the individual retrieval outcomes (event history link, or the bulk Jobs fallback), and with the bot flow reporting turns persisted by the hourly sweep."
          assets={[
            {
              name: 'Notification scope',
              role: 'A temporary channel listens to one explicit topic per selected flow. There is no wildcard, and events outside the channel lifetime are not observed.',
              reference: 'POST /api/v2/notifications/channels · v2.flows.instances.flow.{id}',
            },
            {
              name: 'History availability',
              role: 'A downloaded history, through the event link or a Jobs result, is a full trace; a Jobs 404 is no history; transport or job failures stay retryable; the payload itself declares truncation.',
              reference: 'executionHistoryUri · POST /api/v2/flows/instances/jobs',
            },
            {
              name: 'Bot flow reporting turns',
              role: 'Pulled hourly for every flow with agenticVirtualAgentEnabled, from a per-flow watermark, before the platform’s ~10 day retention expires. Includes sessions that never reached the flow’s exit.',
              reference:
                'GET /api/v2/flows?type=digitalbot|bot · GET /api/v2/analytics/botflows/{botFlowId}/divisions/reportingturns',
            },
          ]}
        />

        <div className="grid grid-kpi">
          <Kpi
            label="Executions observed"
            value={report.observed.toLocaleString()}
            note="While a capture was open"
          />
          <Kpi
            label="Archived"
            value={formatPercent(archiveRate)}
            note={
              report.truncated > 0
                ? `${report.archived.toLocaleString()} full traces · ${report.truncated.toLocaleString()} truncated`
                : `${report.archived.toLocaleString()} full traces`
            }
          />
          <Kpi
            label="No history"
            value={report.noHistory.toLocaleString()}
            note="Genesys kept no trace"
          />
          <Kpi
            label="Needs retry"
            value={report.failed.toLocaleString()}
            note="Failed downloads"
            accent={report.failed > 0}
          />
        </div>

        <Card title="Capture by flow">
          {report.byFlow.length > 0 ? (
            <DataTable label="Capture coverage by flow">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Flow</th>
                    <th scope="col" className="num">
                      Observed
                    </th>
                    <th scope="col" className="num">
                      Archived
                    </th>
                    <th scope="col" className="num">
                      No history
                    </th>
                    <th scope="col" className="num">
                      Failed
                    </th>
                    <th scope="col">Health</th>
                  </tr>
                </thead>
                <tbody>
                  {report.byFlow.map((flow) => (
                    <tr key={flow.flowId}>
                      <td>
                        <strong>{flow.flowName ?? 'Unnamed flow'}</strong>
                        <br />
                        <ShortId id={flow.flowId} />
                      </td>
                      <td className="num">{flow.observed}</td>
                      <td className="num">{flow.archived}</td>
                      <td className="num">{flow.noHistory || '—'}</td>
                      <td className="num">{flow.failed || '—'}</td>
                      <td>
                        {flow.failed > 0 ? (
                          <Pill tone="bad">Needs retry</Pill>
                        ) : flow.archived > 0 ? (
                          <Pill tone="good">Healthy</Pill>
                        ) : (
                          <Pill tone="warn">No archive</Pill>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTable>
          ) : (
            <Empty title="No executions observed yet">
              <span>
                <Link href="/live">Start a live capture</Link> and complete one of its flows.
              </span>
            </Empty>
          )}
        </Card>

        <Card
          title="Hourly turn sweep"
          subtitle="Every AVA session Genesys reports, captured or not"
        >
          {sweep.state === 'ready' ? (
            <>
              <div className="grid grid-kpi">
                <Kpi
                  label="Sessions swept"
                  value={sweep.summary.sessions.toLocaleString()}
                  note={`${sweep.summary.turns.toLocaleString()} turns`}
                />
                <Kpi
                  label="Without a full trace"
                  value={sweep.summary.withoutTrace.toLocaleString()}
                  note="Not in this app’s archive"
                  accent={sweep.summary.withoutTrace > 0}
                />
                <Kpi
                  label="Flows needing attention"
                  value={sweep.summary.flowsWithIssues.toLocaleString()}
                  note={
                    sweep.summary.lastRunAt
                      ? `Of ${sweep.summary.flows.toLocaleString()} · last run ${formatDateTime(sweep.summary.lastRunAt)}`
                      : `Of ${sweep.summary.flows.toLocaleString()} · no run yet`
                  }
                  accent={sweep.summary.flowsWithIssues > 0}
                />
              </div>

              {sweep.flows.some((flow) => flow.lastRunTurns > 0 || flow.lastError) ? (
                <DataTable label="Turn sweep by flow">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Flow</th>
                        <th scope="col">Last run</th>
                        <th scope="col" className="num">
                          Turns
                        </th>
                        <th scope="col" className="num">
                          Sessions
                        </th>
                        <th scope="col">Health</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sweep.flows
                        .filter((flow) => flow.lastRunTurns > 0 || flow.lastError)
                        .map((flow) => (
                          <tr key={flow.flowId}>
                            <td>
                              <strong>{flow.flowName ?? 'Unnamed flow'}</strong>
                              <br />
                              <ShortId id={flow.flowId} />
                            </td>
                            <td>{formatDateTime(flow.lastRunAt)}</td>
                            <td className="num">{flow.lastRunTurns}</td>
                            <td className="num">{flow.lastRunSessions}</td>
                            <td>
                              {flow.lastError ? (
                                <Pill tone="bad">{flow.lastError}</Pill>
                              ) : flow.lastRunComplete ? (
                                <Pill tone="good">Up to date</Pill>
                              ) : (
                                <Pill tone="warn">Catching up</Pill>
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </DataTable>
              ) : (
                <Empty title="No turns in the latest run">
                  Every AVA flow was read to its watermark and none reported new turns.
                </Empty>
              )}
            </>
          ) : sweep.state === 'not-configured' ? (
            <Empty title="Turn sweep not connected">
              Set AVA_TURNS_TABLE, AVA_TURNS_AWS_REGION and AVA_TURNS_ROLE_ARN to read the sweep
              through Vercel OIDC federation.
            </Empty>
          ) : (
            <Empty title="Turn sweep temporarily unavailable">
              The sweep store could not be reached. Its data is unaffected; reload to retry.
            </Empty>
          )}
        </Card>
      </div>
    </>
  );
}
