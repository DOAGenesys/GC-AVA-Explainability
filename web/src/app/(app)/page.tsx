import Link from 'next/link';
import { ToolBars } from '@/components/charts';
import { DataTable } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { TechnicalAssets } from '@/components/technical-assets';
import { Card, Empty, Kpi } from '@/components/ui';
import { getReadiness } from '@/server/config';
import { getDatabaseStatus, getOverviewMetrics, getToolStats } from '@/server/db';

export const dynamic = 'force-dynamic';

const WINDOW_DAYS = 7;

export default async function DashboardPage() {
  const readiness = getReadiness();
  if (!readiness.databaseConfigured) return <NotConfigured missing={readiness.missing} />;

  const status = await getDatabaseStatus();
  if (status.state === 'schema-missing') return <SchemaMissing missing={status.missingTables} />;
  if (status.state === 'unreachable') return <DatabaseUnreachable />;

  const [metrics, tools] = await Promise.all([
    getOverviewMetrics(WINDOW_DAYS),
    getToolStats(WINDOW_DAYS),
  ]);

  const archiveEmpty = metrics.executionsArchived === 0 && metrics.executionsNoHistory === 0;

  return (
    <>
      <PageHeader
        title="Overview"
        description={`What your AVAs did in the last ${WINDOW_DAYS} days, from their full execution traces.`}
        action={
          <Link className="btn-link-primary" href="/live">
            Start live capture
          </Link>
        }
      />

      <div className="stack">
        <TechnicalAssets
          summary="A flow notification supplies the execution pointer and a pre-signed history link, so a full trace normally costs no Platform API call. An asynchronous Jobs request covers up to 10 executions whose events lack a usable link."
          assets={[
            {
              name: 'Notifications topic',
              role: 'One concrete topic per flow emits executionId, flowId, conversationId and executionHistoryUri directly, with no wildcard or discovery request.',
              reference: 'v2.flows.instances.flow.{id}',
            },
            {
              name: 'Event history link',
              role: 'A pre-signed link, valid for about an hour, to the same complete history the Jobs API would return, including AVA and tool evidence.',
              reference: 'executionHistoryUri · executionHistoryUriTtl',
            },
            {
              name: 'Jobs fallback',
              role: 'A single asynchronous job accepts up to 10 execution IDs whose links were missing or unusable, and is polled until its result list is ready.',
              reference: 'POST /api/v2/flows/instances/jobs · GET …/jobs/{jobId}',
            },
          ]}
        />

        {archiveEmpty ? (
          <div className="capture-overview">
            <div>
              <span>01</span>
              <strong>Listen</strong>
              <p>Pick the AVA flows to watch and start a live capture.</p>
            </div>
            <div>
              <span>02</span>
              <strong>Archive</strong>
              <p>Each completed execution&apos;s full trace is saved within seconds.</p>
            </div>
            <div>
              <span>03</span>
              <strong>Explain</strong>
              <p>Review every session, tool call and outcome here.</p>
            </div>
            <Link href="/live">
              <span aria-hidden="true">●</span>
              Start live capture
            </Link>
          </div>
        ) : null}

        <div className="grid grid-kpi">
          <Kpi
            label="Full traces"
            value={metrics.executionsArchived.toLocaleString()}
            note={
              metrics.truncatedTraces > 0
                ? `${metrics.truncatedTraces.toLocaleString()} truncated by Genesys`
                : `Last ${WINDOW_DAYS} days`
            }
          />
          <Kpi
            label="Tool calls"
            value={metrics.toolCalls.toLocaleString()}
            note={`${metrics.toolFailures.toLocaleString()} took a failure path`}
            accent={metrics.toolFailures > 0}
          />
          <Kpi
            label="No history"
            value={metrics.executionsNoHistory.toLocaleString()}
            note="Genesys kept no trace"
          />
          <Kpi
            label="API calls, 24h"
            value={metrics.apiCalls24h.toLocaleString()}
            note={
              metrics.apiCallsPerExecution != null
                ? `${metrics.apiCallsPerExecution.toFixed(2)} per execution`
                : 'Trace downloads are free'
            }
          />
        </div>

        <Card
          title="Tool activity"
          subtitle="Data action calls from captured traces"
          action={<Link href="/tools">All tools</Link>}
        >
          {tools.length > 0 ? (
            <ToolBars data={tools.slice(0, 12)} />
          ) : (
            <Empty title="No tool calls yet">
              Start a live capture and complete one of its flows. Its tool calls appear here.
            </Empty>
          )}
        </Card>
      </div>
    </>
  );
}

function NotConfigured({ missing }: { missing: string[] }) {
  return (
    <>
      <PageHeader
        eyebrow="Configuration"
        title="Finish setup"
        description="The app is deployed but cannot capture or display anything yet."
      />
      <Card title="Missing configuration">
        {missing.length > 0 ? (
          <DataTable label="Missing environment variables">
            <table>
              <thead>
                <tr>
                  <th scope="col">Environment variable</th>
                  <th scope="col">Needed for</th>
                </tr>
              </thead>
              <tbody>
                {missing.map((key) => (
                  <tr key={key}>
                    <td>
                      <code>{key}</code>
                    </td>
                    <td>{PURPOSE[key] ?? 'Application configuration'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTable>
        ) : (
          <Empty title="Nothing missing">Configuration looks complete.</Empty>
        )}
      </Card>
    </>
  );
}

function SchemaMissing({ missing }: { missing: string[] }) {
  return (
    <>
      <PageHeader
        eyebrow="Database setup"
        title="Apply the database schema"
        description="Postgres is connected, but the observability tables have not been created."
      />
      <Card title="Run this once" subtitle="From the web directory, against this database">
        <pre className="code-block">
          <code>{'POSTGRES_URL="<this deployment\u2019s connection string>" npm run db:init'}</code>
        </pre>
        <p className="hint">
          The schema is idempotent, so re-running it is safe. Reload this page afterwards.
        </p>
      </Card>
      <Card title="Missing tables">
        <DataTable label="Missing database tables">
          <table>
            <thead>
              <tr>
                <th scope="col">Table</th>
              </tr>
            </thead>
            <tbody>
              {missing.map((table) => (
                <tr key={table}>
                  <td>
                    <code>{table}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTable>
      </Card>
    </>
  );
}

function DatabaseUnreachable() {
  return (
    <>
      <PageHeader
        eyebrow="Connection issue"
        title="Database unreachable"
        description="The app is configured but could not open a connection to Postgres."
      />
      <Card title="What to check">
        <ul className="checklist">
          <li>
            <code>POSTGRES_URL</code> points at a running database.
          </li>
          <li>The database is not paused or sleeping.</li>
          <li>Any IP allow list permits connections from Vercel.</li>
        </ul>
      </Card>
    </>
  );
}

const PURPOSE: Record<string, string> = {
  APP_SESSION_SECRET: 'Signing the app session and encrypting Genesys tokens in the cookie',
  POSTGRES_URL: 'Storing captured execution traces and tool calls',
};
