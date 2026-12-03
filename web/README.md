# AVA Observability

An event-driven explainability workspace for Genesys Cloud Agentic Virtual Agents.

The application watches completed flow executions in real time, extracts the exact execution
pointer from each notification, downloads the full execution history through the pre-signed link
the notification carries (falling back to the bulk Jobs API), and archives tool-level evidence in
Postgres.

## The capture contract

The application subscribes to one topic only:

```text
v2.flows.instances.flow.{id}
```

Its event body carries the three identifiers the archive needs, plus a pre-signed link to the
execution's full history:

```json
{
  "executionId": "5c1550fd-dbb7-5da1-b337-25b42af123d7",
  "flowId": "56155fa0-92cd-574b-b7cf-0fafad91fd2f",
  "conversationId": "33b6e980-095b-51a7-ae3e-02be439ac4bc",
  "executionHistoryUri": "https://api-downloads.<region>/<signed path>",
  "executionHistoryUriTtl": 3600
}
```

That eliminates `/api/v2/flows/instances/query` entirely, and, when the link is usable, the Jobs
API too. There is no conversation-to-execution discovery step and no scheduled polling.

The link is bearer-equivalent until it expires. The browser keeps it in memory only, withholds it
from every displayed and copied event, and sends it solely to this app's own capture route. The
server fetches it only from `api-downloads.<region>` of the signed-in user's region, without an
Authorization header and without following redirects, caps the size, and archives the document
only if it names the same `executionId` and `flowId`. The link is never logged or persisted.

## How capture works

1. The user signs in with Genesys Cloud using Authorization Code + PKCE.
2. On **Sessions**, the user adds one or many concrete flow IDs to the live capture.
3. The server creates one authenticated Notifications channel.
4. The browser subscribes to one `v2.flows.instances.flow.{id}` topic per selected flow.
5. Each event is validated and deduplicated by `executionId`.
6. Executions whose event carries a live link are sent to the server within about a second, up to
   ten per request, and the server downloads each history through its link.
7. Executions without a usable link collect until either:
   - ten of them are ready,
   - the oldest has waited 30 seconds,
   - the user chooses **Archive now**, or
   - capture is stopped.

   The server then submits them, up to ten per job, to `/api/v2/flows/instances/jobs`. A link that
   fails any server-side check or download takes the same Jobs path in the same request.

8. Successful download payloads are parsed and stored in `ava_executions`; tool calls are flattened
   into `ava_tool_calls`.

The browser shows each event moving through `Queued → Retrieving trace → Archived`, with distinct
states for permanent `NO_HISTORY`, retryable download failures, duplicates, and already-settled
executions.

## API efficiency

Live channel creation costs one Platform API call. WebSocket events themselves consume no polling
budget.

An execution whose event carries a usable link costs **zero** Platform API calls: the link is
served from the regional download host, which does not consume the Platform API allowance.

Only the Jobs fallback spends API calls, at the measured Jobs ceiling:

| Retrieval                  | Platform calls | Calls per execution |
| -------------------------- | -------------- | ------------------- |
| Event link                 | 0              | **0**               |
| Jobs fallback, batch of 1  | 2              | 2.0                 |
| Jobs fallback, batch of 5  | 2              | 0.4                 |
| Jobs fallback, batch of 10 | 2              | 0.2                 |

Ten execution IDs are accepted; eleven receive a hard `422`. The application caps requests at ten
and retains the existing bisect behavior for a rejected batch. Every capture run records how many
executions came through the event link, how many fell back to Jobs and why, and the Platform API
calls it spent; the capture panel shows the running total.

Before retrieving anything, the server skips execution IDs already stored as `ARCHIVED` or
`NO_HISTORY`, so duplicate notifications and repeated captures do not spend Genesys API budget.

## User experience

The interface is deliberately lean: two pages, **Overview** and **Sessions**, a one-sentence header
on each, actions only when they apply, and technical detail behind a disclosure.

**Sessions** is the single place to capture and investigate:

- **Live capture**: a known-flow picker with "Add all", a paste box for flow IDs, removable flow
  chips, the connection status, a single Start or Stop button and a one-line tally of archived,
  no-history, pending and API-call counts. A collapsed event log holds one row per notification
  with its status, an "Open session" link, copyable IDs and the event JSON.
- **Session list**: stored sessions plus the executions being captured right now. An execution
  appears the moment its notification arrives, shows "Archiving…" and links to its session as soon
  as the trace is stored; sessions captured in this browser are marked "New".

Capture runs in the app shell rather than in a page, so it keeps listening while the user opens a
session or the overview. A sidebar indicator shows that it is running, with archived and pending
counts, from any page. Stopping capture or signing out first archives every pending execution, and
closing the tab while capture runs or pointers are unarchived asks for confirmation. "Retry failed"
and "Archive now" appear only when something failed or is waiting for a Jobs batch. The in-memory
event limit is 500 entries.

Overview and Sessions refresh themselves every 10 seconds while the tab is visible, and right after
the capture archives a session. A session page refreshes the same way until its trace arrives.
Every timestamp is shown in the viewer's own time zone.

A session page is the single pane for one conversation: its outcome, AVA, timing and a **Tools**
summary (calls, failures and latency per tool), then the conversation with each tool call in place
and expandable to its recorded inputs and outputs. Flow-level actions and the raw flow timeline sit
in disclosures below. A captured session includes the flow exit, nested AVA conversation and tool
evidence; channel and bot-session analytics classifications remain unknown because they are not
part of execution history.

The overview summarizes the last seven days and shows a three-step getting-started strip until the
archive has its first trace. The retired `/live`, `/tools`, `/coverage` and `/budget` addresses
redirect to Sessions or the overview.

Every page carries a one-row **Genesys Cloud assets** disclosure that names the Genesys channel,
notification topic, event history link, Jobs fallback and reporting turns relevant to that section.
Expanding it explains how those assets connect, with their API references.

## Important coverage boundary

This is an interactive WebSocket capture surface. A topic is active only while a signed-in browser
keeps the app open, and WebSocket topics require concrete flow IDs—wildcards are not supported.
Capture counts therefore describe **observed executions**, not an estimate of every execution in
the org.

Genesys only emits retrievable execution history for executions that terminate and are retained.
An explicit Jobs `404` is stored as `NO_HISTORY` and never retried. Other failures remain retryable.

For an always-on production collector, use the same link-first contract, with ten-ID Jobs batching
as the fallback, behind a durable transport such as EventBridge. The browser implementation intentionally optimizes
interactive investigation rather than claiming background durability.

## Server-side turn sweep

Two gaps remain even with a durable EventBridge collector: an execution that never reaches its
flow's exit emits no notification and has no history, and the Genesys analytics retention is
about ten days. The AWS stack (`infra/aws/turns.tf`) closes both with an hourly sweep of
`GET /api/v2/analytics/botflows/{botFlowId}/divisions/reportingturns` for every flow whose
`agenticVirtualAgentEnabled` flag is set. Raw pages go to S3 and merged sessions to DynamoDB, from a
per-flow watermark with overlap, so a failed run is recovered by the next one.

Since the September and October 2026 releases each AVA turn carries its tool calls (name, type,
status, latency, origin, target) and the AVA's name and version. The sweep therefore records which
tools ran, in which turn, and how they ended, for every session, including those without
execution history. Tool inputs and outputs still exist only in execution history.

The web app reads the sweep with short-lived credentials from Vercel OIDC federation; the IAM role
it assumes can only `Query` and `GetItem` the turns table. The Sessions page merges sweep sessions
with stored ones (a session known only from reporting turns is labelled **Turn metadata**), and the
session page falls back to the turn conversation and its tool calls when no trace exists. The
session list reuses one sweep read for a minute, since the sweep writes hourly. Without the three
`AVA_TURNS_*` variables the app runs unchanged.

## Security

- Genesys access and refresh tokens remain in an AES-256-GCM encrypted HttpOnly cookie.
- The browser receives only the opaque Genesys WebSocket `connectUri`.
- Channel creation and capture routes require a signed app session and same-origin CSRF token.
- All Genesys operations run as the signed-in user; there is no stored client-credentials identity.
- Sign-in accepts only Genesys Cloud region domains. The token exchange, profile lookup and history
  downloads go to hosts derived from that region, so an arbitrary domain cannot mint a session or
  supply traces.
- The CSP permits only the regional Genesys streaming host families in addition to same-origin
  connections.
- Event payloads are not logged. Channel URIs and ids, event history links and OAuth tokens are
  never logged or persisted, and history links are withheld from displayed and copied events.

The signed-in user needs permission to create notification subscriptions and view Architect flow
instances for the selected divisions.

## Configuration

Copy `.env.example` to `.env.local`:

| Variable                        | Required | Purpose                                      |
| ------------------------------- | -------- | -------------------------------------------- |
| `APP_SESSION_SECRET`            | Yes      | Session signing and token-cookie encryption. |
| `POSTGRES_URL`                  | Yes      | Execution and capture archive.               |
| `GENESYS_REGION`                | No       | Default region shown at sign-in.             |
| `JOBS_MAX_IDS`                  | No       | Jobs ceiling; default and maximum is 10.     |
| `SESSION_TTL_MINUTES`           | No       | Signed-in session lifetime; default 720.     |
| `AVA_TURNS_TABLE`               | No       | DynamoDB table written by the turn sweep.    |
| `AVA_TURNS_AWS_REGION`          | No       | Region of that table.                        |
| `AVA_TURNS_ROLE_ARN`            | No       | Read-only role assumed through Vercel OIDC.  |
| `NEXT_PUBLIC_ENVIRONMENT_LABEL` | No       | Sidebar environment label.                   |
| `NEXT_PUBLIC_APP_VERSION`       | No       | Sidebar version label.                       |

Apply the database schema once:

```powershell
npm install
npm run db:init
```

Run locally:

```powershell
npm run dev
```

Before deployment:

```powershell
npm run check
npm run build
```

## Key files

```text
src/app/(app)/sessions/page.tsx         Sessions: live capture and the session list
src/app/(app)/sessions/[sessionId]/     One session: outcome, tools and conversation
src/components/capture-provider.tsx     App-wide WebSocket, queue and archive engine
src/components/capture-panel.tsx        Flow picker, start and stop, tally and event log
src/components/sessions-table.tsx       Stored and in-flight sessions
src/components/technical-assets.tsx     Per-section capture lineage
src/lib/notification-events.ts          Topic construction, event-pointer and history-link handling
src/app/api/notifications/channel/      Authenticated channel creation
src/app/api/capture/executions/         Authenticated capture endpoint (event link, then Jobs)
src/server/capture/                      Deduplication, retrieval and persistence
src/server/genesys/history-link.ts      Event history link checks and verified download
src/server/genesys/ava.ts               Jobs API fallback and execution trace parser
src/server/db/index.ts                   Archive writes, capture metrics and reads
src/server/db/schema.sql                 Postgres schema
src/server/turns/store.ts                Turn sweep reader (DynamoDB via Vercel OIDC)
src/lib/turn-evidence.ts                 Turn sweep parsing and session merge
src/lib/session-tools.ts                 Per-session tool summary from either source
src/components/turn-evidence.tsx         Conversation view built from reporting turns
```

## Verification

`npm run check` runs formatting, strict lint, TypeScript and the Vitest suite. The tests include the
real flow-instance notification contract, multi-flow topic building, pointer validation, history
link extraction and redaction, the link host and document checks, the zero-call link path and its
Jobs fallback, ten-ID capture limits, deduplication and trace parsing.
