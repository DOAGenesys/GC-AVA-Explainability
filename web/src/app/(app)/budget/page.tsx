import { BudgetLine } from '@/components/charts';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { TechnicalAssets } from '@/components/technical-assets';
import { Card, Empty, Kpi, Pill, formatDateTime, formatMs } from '@/components/ui';
import { listCaptureRuns } from '@/server/db';

export const dynamic = 'force-dynamic';

/**
 * API budget and capture health.
 *
 * This page exists because the design rests on measured numbers - zero calls for an execution whose
 * completion event carried a history link, and two calls per Jobs batch of ten (0.2 per execution)
 * for the rest - and a number nobody watches is a number that quietly stops being true. Every
 * capture batch records its own call count.
 */
export default async function BudgetPage() {
  const runs = await listCaptureRuns(120);

  // react-hooks/purity cannot yet tell a Server Component from a client one. This renders once per
  // request on the server, so there is no re-render for an unstable clock read to destabilise.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const last24h = runs.filter((r) => now - Date.parse(r.startedAt) < 86_400_000);
  const calls24h = last24h.reduce((sum, r) => sum + r.apiCalls, 0);
  const direct24h = last24h.reduce((sum, r) => sum + (r.directDownloads ?? 0), 0);
  const fetched24h = last24h.reduce((sum, r) => sum + r.executionsFetched, 0);
  const rateLimited24h = last24h.reduce((sum, r) => sum + r.rateLimited, 0);
  const failures24h = last24h.filter((r) => !r.ok).length;
  const problems24h = failures24h + rateLimited24h;

  const fetchedTotal = runs.reduce((sum, r) => sum + r.executionsFetched, 0);
  const meanRatio =
    fetchedTotal > 0 ? runs.reduce((sum, r) => sum + r.apiCalls, 0) / fetchedTotal : null;

  const series = [...runs]
    .filter((r) => r.kind === 'capture')
    .reverse()
    .slice(-40)
    .map((r) => ({
      at: new Date(r.startedAt).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
      }),
      apiCalls: r.apiCalls,
      perExecution: r.apiCallsPerExecution,
    }));

  return (
    <>
      <PageHeader
        title="API budget"
        description="Platform API calls spent on capture. Executions archived through their event link cost none, and trace downloads never count against the API allowance."
      />

      <div className="stack">
        <TechnicalAssets
          summary="The capture path spends Platform API calls on one channel creation per capture and, only for events without a usable history link, asynchronous Jobs submit/poll requests. Topic events and trace downloads are outside that count."
          assets={[
            {
              name: 'Channel creation',
              role: 'One API request per capture. Topic subscriptions then travel over its WebSocket, and incoming events add no API calls.',
              reference: 'POST /api/v2/notifications/channels',
            },
            {
              name: 'Event history link',
              role: 'Each completion event carries a pre-signed link, valid for executionHistoryUriTtl seconds (3600 observed). The server downloads it from the signed-in region’s download host and verifies the execution and flow IDs, at zero API calls.',
              reference: 'v2.flows.instances.flow.{id} · executionHistoryUri',
            },
            {
              name: 'Jobs fallback',
              role: 'Only for events without a usable link. One submit carries up to 10 execution IDs and is polled until complete, so a full batch costs 0.2 calls per execution. Its downloads also come from the download host.',
              reference: 'POST /api/v2/flows/instances/jobs · GET …/jobs/{jobId}',
            },
          ]}
        />

        <div className="grid grid-kpi">
          <Kpi
            label="API calls, 24h"
            value={calls24h.toLocaleString()}
            note={`${last24h.length} capture ${last24h.length === 1 ? 'batch' : 'batches'}`}
          />
          <Kpi
            label="Calls per execution"
            value={meanRatio?.toFixed(2) ?? '—'}
            note="0 via event link · 0.2 per full Jobs batch"
            accent={meanRatio != null && meanRatio > 0.5}
          />
          <Kpi
            label="Via event link, 24h"
            value={fetched24h > 0 ? `${Math.round((direct24h / fetched24h) * 100)}%` : '—'}
            note={`${direct24h.toLocaleString()} of ${fetched24h.toLocaleString()} executions`}
          />
          <Kpi
            label="Problems, 24h"
            value={problems24h.toLocaleString()}
            note={`${failures24h.toLocaleString()} failed runs · ${rateLimited24h.toLocaleString()} rate limited`}
            accent={problems24h > 0}
          />
        </div>

        {meanRatio != null && meanRatio > 0.5 ? (
          <div className="callout alert">
            <strong>Executions are reaching the Jobs fallback.</strong> A job costs the same two
            calls for one execution or ten. Check the capture logs for why events arrived without a
            usable history link.
          </div>
        ) : null}

        <Card title="Capture cost over time" subtitle="Calls per run against calls per execution">
          {series.length > 0 ? (
            <BudgetLine data={series} />
          ) : (
            <Empty title="No capture batches recorded yet" />
          )}
        </Card>

        <Card title="Capture history" subtitle="Newest first">
          {runs.length > 0 ? (
            <DataTable label="Capture batch history">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Started</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">
                      Duration
                    </th>
                    <th scope="col" className="num">
                      API calls
                    </th>
                    <th scope="col" className="num">
                      Retrieved
                    </th>
                    <th scope="col" className="num">
                      Via link
                    </th>
                    <th scope="col" className="num">
                      No history
                    </th>
                    <th scope="col" className="num">
                      Calls / exec
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {runs.slice(0, 60).map((run) => (
                    <tr key={run.id}>
                      <td>{formatDateTime(run.startedAt)}</td>
                      <td>
                        {run.ok ? (
                          <Pill tone="good">OK</Pill>
                        ) : (
                          <Pill tone="bad">{run.error?.slice(0, 60) ?? 'Failed'}</Pill>
                        )}
                      </td>
                      <td className="num">{formatMs(run.durationMs)}</td>
                      <td className="num">{run.apiCalls}</td>
                      <td className="num">{run.executionsRetrieved || '—'}</td>
                      <td className="num">{run.directDownloads ?? '—'}</td>
                      <td className="num">{run.executionsNoHistory || '—'}</td>
                      <td className="num">{run.apiCallsPerExecution?.toFixed(3) ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTable>
          ) : (
            <Empty title="No capture has run yet">
              Start a live capture and complete one of its flows.
            </Empty>
          )}
        </Card>
      </div>
    </>
  );
}
