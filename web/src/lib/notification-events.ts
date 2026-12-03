export const FLOW_INSTANCE_TOPIC = {
  template: 'v2.flows.instances.flow.{id}',
  label: 'Flow execution completed',
  description:
    'Delivers the execution, flow and conversation identifiers plus a pre-signed link to the full execution history, so retrieval needs no discovery and no Platform API call.',
  fields: [
    'executionId',
    'conversationId',
    'flowId',
    'flowExitReason',
    'execution',
    'executionHistoryUri',
    'executionHistoryUriTtl',
  ],
} as const;

/**
 * The pre-signed history link is bearer-equivalent until it expires: anyone holding it can download
 * the full trace, customer messages included. It may travel to this app's own capture route, but
 * must never be displayed, copied, logged or persisted.
 */
export const HISTORY_URI_FIELD = 'executionHistoryUri';
const HISTORY_URI_TTL_FIELD = 'executionHistoryUriTtl';
export const HISTORY_URI_MAX_LENGTH = 4096;
const HISTORY_URI_REDACTED = '[pre-signed link withheld]';
/** Observed TTL is 3600 s. Without one, assume a short life so a stale link falls back to Jobs. */
const HISTORY_URI_DEFAULT_TTL_SECONDS = 600;
/** The TTL counts from publication rather than receipt, and the server still has to fetch it. */
const HISTORY_URI_EXPIRY_MARGIN_MS = 60_000;

/** Well below the Genesys 1,000-topic channel limit while remaining practical for an AVA estate. */
export const MAX_CAPTURE_FLOWS = 100;

export interface BuiltNotificationTopics {
  flowIds: string[];
  topics: string[];
  errors: string[];
}

export interface NormalizedNotification {
  topicName: string;
  body: unknown;
  raw: unknown;
}

export interface ExecutionPointer {
  executionId: string;
  flowId: string;
  conversationId: string;
}

export interface HistoryLink {
  uri: string;
  /** Epoch milliseconds after which the link is treated as expired. */
  expiresAtMs: number;
}

export interface EventHighlight {
  key: string;
  value: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FLOW_INSTANCE_TOPIC_PATTERN = /^v2\.flows\.instances\.flow\.[^.]+$/i;

export function isGenesysId(value: string): boolean {
  return UUID.test(value);
}

/**
 * Accept pasted IDs separated by commas, spaces or newlines, normalize casing and preserve order.
 */
export function parseFlowIds(value: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const candidate of value.split(/[\s,;]+/)) {
    const id = candidate.trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Build one concrete flow-instance topic per flow.
 *
 * WebSocket topics do not support wildcards; explicit IDs are the only reliable subscription
 * contract and are also what lets the UI describe exactly what it is capturing.
 */
export function buildNotificationTopics(input: { flowIds: string[] }): BuiltNotificationTopics {
  const flowIds = parseFlowIds(input.flowIds.join(','));
  const errors: string[] = [];

  if (flowIds.length === 0) errors.push('Add at least one flow.');
  if (flowIds.length > MAX_CAPTURE_FLOWS) {
    errors.push(`Capture supports up to ${MAX_CAPTURE_FLOWS} flows at once.`);
  }

  const invalid = flowIds.filter((flowId) => !isGenesysId(flowId));
  if (invalid.length > 0) {
    errors.push(
      `${invalid.length} flow ${invalid.length === 1 ? 'ID is' : 'IDs are'} not valid UUIDs.`,
    );
  }

  return {
    flowIds,
    topics:
      errors.length === 0
        ? flowIds.map((flowId) => FLOW_INSTANCE_TOPIC.template.replace('{id}', flowId))
        : [],
    errors,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Accept a direct WebSocket notification as well as an EventBridge-wrapped copy. */
export function normalizeNotification(value: unknown): NormalizedNotification {
  const raw = value;
  let envelope = record(value);
  const detail = record(envelope?.detail);
  if (detail) envelope = detail;

  const topicName =
    typeof envelope?.topicName === 'string' ? envelope.topicName : 'Unidentified notification';
  const body = envelope && 'eventBody' in envelope ? envelope.eventBody : (envelope ?? value);
  return { topicName, body, raw };
}

export function notificationLabel(topicName: string): string {
  return FLOW_INSTANCE_TOPIC_PATTERN.test(topicName) ? FLOW_INSTANCE_TOPIC.label : topicName;
}

/**
 * Validate the zero-discovery pointer carried by a flow-instance notification.
 */
export function extractExecutionPointer(body: unknown): ExecutionPointer | null {
  const source = record(body);
  if (!source) return null;
  const execution = record(source.execution);
  const flow = record(execution?.flow);
  const conversation = record(execution?.conversation);

  const rawExecutionId = source.executionId ?? execution?.executionId ?? execution?.id;
  const rawFlowId = source.flowId ?? execution?.flowId ?? flow?.id;
  const rawConversationId = source.conversationId ?? execution?.conversationId ?? conversation?.id;

  const executionId = typeof rawExecutionId === 'string' ? rawExecutionId.trim() : '';
  const flowId = typeof rawFlowId === 'string' ? rawFlowId.trim() : '';
  const conversationId = typeof rawConversationId === 'string' ? rawConversationId.trim() : '';

  if (![executionId, flowId, conversationId].every(isGenesysId)) return null;
  return {
    executionId: executionId.toLowerCase(),
    flowId: flowId.toLowerCase(),
    conversationId: conversationId.toLowerCase(),
  };
}

/** Read the event's pre-signed history link, if it carries a usable one. */
export function extractHistoryLink(body: unknown, receivedAtMs: number): HistoryLink | null {
  const source = record(body);
  const rawUri = source?.[HISTORY_URI_FIELD];
  const uri = typeof rawUri === 'string' ? rawUri.trim() : '';
  if (!uri.startsWith('https://') || uri.length > HISTORY_URI_MAX_LENGTH) return null;

  const ttlSeconds = Number(source?.[HISTORY_URI_TTL_FIELD]);
  const ttl =
    Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : HISTORY_URI_DEFAULT_TTL_SECONDS;
  return { uri, expiresAtMs: receivedAtMs + ttl * 1000 - HISTORY_URI_EXPIRY_MARGIN_MS };
}

export function isHistoryLinkLive(link: HistoryLink | undefined, nowMs: number): boolean {
  return link !== undefined && link.expiresAtMs > nowMs;
}

/** A copy of a notification with every pre-signed history link withheld, safe to show or copy. */
export function redactHistoryLinks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactHistoryLinks);
  const source = record(value);
  if (!source) return value;
  return Object.fromEntries(
    Object.entries(source).map(([key, entry]) => [
      key,
      key === HISTORY_URI_FIELD && typeof entry === 'string'
        ? HISTORY_URI_REDACTED
        : redactHistoryLinks(entry),
    ]),
  );
}

function printable(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

/** Compact, copyable identifiers and outcomes shown above an event's complete JSON. */
export function eventHighlights(body: unknown): EventHighlight[] {
  const source = record(body);
  if (!source) return [];

  const preferred = [
    'executionId',
    'conversationId',
    'flowId',
    'flowVersion',
    'flowType',
    'flowExitReason',
    'executionItemsTruncated',
    'endDateTime',
  ];
  const highlights: EventHighlight[] = [];
  for (const key of preferred) {
    const value = printable(source[key]);
    if (value !== null) highlights.push({ key, value });
  }
  return highlights;
}
