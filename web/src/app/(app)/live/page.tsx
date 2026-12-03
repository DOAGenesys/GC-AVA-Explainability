import { NotificationStream } from '@/components/notification-stream';
import { PageHeader } from '@/components/page-header';
import { TechnicalAssets } from '@/components/technical-assets';
import { listAvaFlowOptions } from '@/server/db';

export const dynamic = 'force-dynamic';

export default async function LiveEventsPage() {
  // Flow suggestions are a convenience, not a dependency of live notifications. The viewer still
  // works when the archive database is unavailable because users can paste a concrete flow id.
  const flowOptions = await listAvaFlowOptions().catch(() => []);

  return (
    <>
      <PageHeader
        title="Live capture"
        description="Pick the AVA flows to watch and start. Every execution that completes while this page is open is archived with its full trace, usually within seconds."
      />
      <div className="stack">
        <TechnicalAssets
          summary="The signed-in Genesys user opens a notification channel and subscribes to exact flow topics. Each event's pre-signed history link is downloaded server-side; only events without a usable link go to the bulk Jobs API."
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
              role: 'One concrete subscription per selected flow is sent over the WebSocket; wildcards are not supported.',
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
          ]}
        />
        <NotificationStream flowOptions={flowOptions} />
      </div>
    </>
  );
}
