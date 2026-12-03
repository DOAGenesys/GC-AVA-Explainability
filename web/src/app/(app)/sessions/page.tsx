import { AutoRefresh } from '@/components/auto-refresh';
import { CapturePanel } from '@/components/capture-panel';
import { PageHeader } from '@/components/page-header';
import { SessionsTable, type SessionListItem } from '@/components/sessions-table';
import { TechnicalAssets } from '@/components/technical-assets';
import { mergeTurnSessions } from '@/lib/turn-evidence';
import { listAvaFlowOptions, listSessions } from '@/server/db';
import { listTurnSessions } from '@/server/turns/store';

export const dynamic = 'force-dynamic';

const WINDOW_DAYS = 7;
const SESSION_LIMIT = 300;

export default async function SessionsPage() {
  // Capture does not depend on these reads: a pasted flow ID still works when the archive or the
  // turn store cannot be reached, and the page says which part is missing.
  const [stored, turnSessions, flowOptions] = await Promise.all([
    listSessions(WINDOW_DAYS, SESSION_LIMIT).catch(() => null),
    listTurnSessions(WINDOW_DAYS, SESSION_LIMIT),
    listAvaFlowOptions().catch(() => []),
  ]);
  const sessions: SessionListItem[] = mergeTurnSessions(
    stored ?? [],
    turnSessions.state === 'ready' ? turnSessions.data : [],
    SESSION_LIMIT,
  ).map((session) => ({
    sessionId: session.sessionId,
    executionId: session.executionId,
    flowName: session.flowName,
    dateCreated: session.dateCreated,
    botResult: session.botResult,
    botResultCategory: session.botResultCategory,
    turnCount: session.turnCount,
    toolCallCount: session.toolCallCount,
    toolFailureCount: session.toolFailureCount,
    retrievalStatus: session.retrievalStatus,
    turnEvidence: session.turnEvidence,
  }));

  return (
    <>
      <PageHeader
        title="Sessions"
        description="Capture AVA flows live, then open any session to see its conversation, tool calls and outcome."
        action={<AutoRefresh renderedAt={new Date().toISOString()} />}
      />

      <div className="stack">
        <TechnicalAssets
          summary="The signed-in Genesys user opens a notification channel and subscribes to the selected flows. Each event's pre-signed history link is downloaded server-side, and only events without a usable link go to the bulk Jobs API. Sessions that never reach their flow's exit come from bot flow reporting turns."
          assets={[
            {
              name: 'Genesys OAuth',
              role: 'Authorization Code with PKCE supplies a user-context token, so division and API permissions match the signed-in Genesys user.',
              reference: 'OAuth 2.0 Authorization Code + PKCE',
            },
            {
              name: 'Notifications channel',
              role: 'One API request creates a temporary channel and returns the WebSocket address used for the live stream.',
              reference: 'POST /api/v2/notifications/channels',
            },
            {
              name: 'Flow-instance topic',
              role: 'One concrete subscription per selected flow identifies the execution, flow and conversation that belong together; wildcards are not supported.',
              reference: 'v2.flows.instances.flow.{id}',
            },
            {
              name: 'Event history link',
              role: 'Each event carries a pre-signed link to its full trace. The browser never shows or copies it; the server fetches it only from the signed-in region’s download host and checks the execution and flow IDs inside.',
              reference: 'executionHistoryUri · executionHistoryUriTtl',
            },
            {
              name: 'Jobs fallback',
              role: 'Executions whose link is missing, expired or unusable are submitted together, up to 10 per asynchronous job, which is polled until it returns a download link per execution.',
              reference: 'POST /api/v2/flows/instances/jobs · GET …/jobs/{jobId}',
            },
            {
              name: 'Bot flow reporting turns',
              role: 'Each AVA turn with the customer input, the AVA prompts, the AVA name and version, and every tool call with its status and latency. Tool inputs and outputs are not included.',
              reference: 'GET /api/v2/analytics/botflows/{botFlowId}/divisions/reportingturns',
            },
          ]}
        />

        <CapturePanel flowOptions={flowOptions} />

        {stored === null ? (
          <div className="timeline-notice is-warning">
            <strong>Stored sessions cannot be loaded right now.</strong>
            Live capture still works; sessions it archives appear here once the database is
            reachable again.
          </div>
        ) : null}
        {turnSessions.state === 'unavailable' ? (
          <div className="timeline-notice is-warning">
            <strong>Some sessions are missing.</strong>
            Sessions known only from the hourly turn sweep will reappear once its store can be
            reached again.
          </div>
        ) : null}

        <SessionsTable sessions={sessions} />
      </div>
    </>
  );
}
