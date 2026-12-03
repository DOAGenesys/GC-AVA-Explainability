/** Shared response contract between the capture backend and Live capture UI. */

export type CaptureExecutionStatus =
  'skipped_settled' | 'skipped_duplicate' | 'archived' | 'no_history' | 'download_failed';

/**
 * `event-uri` is the pre-signed link carried by the completion event itself and costs no Platform
 * API call. `jobs` is the bulk Jobs fallback for events without a usable link.
 */
export type CaptureRetrievalMethod = 'event-uri' | 'jobs';

/** Why an event's link was not used, so the Jobs fallback rate can be explained. */
export type HistoryLinkFallbackReason =
  | 'invalid'
  | 'host'
  | 'expired'
  | 'no_region'
  | 'status'
  | 'network'
  | 'too_large'
  | 'not_json'
  | 'mismatch';

export interface CaptureExecutionResult {
  executionId: string;
  status: CaptureExecutionStatus;
  jobsStatusCode: string | null;
  retrievalMethod?: CaptureRetrievalMethod;
  bytes?: number;
  /** Route-safe id of the Sessions entry materialized from this result. */
  sessionId?: string;
}

export interface CaptureJobSummary {
  size: number;
  accepted: boolean;
  jobId?: string;
  jobState?: string;
  entities?: number;
  apiCalls: number;
  error?: string;
}

export interface CaptureMetrics {
  requested: number;
  deduped: number;
  skippedSettled: number;
  fetched: number;
  archived: number;
  noHistory: number;
  downloadFailed: number;
  /** Executions retrieved through the event's own link, at zero Platform API calls. */
  directDownloads: number;
  /** Executions sent to the Jobs API because no usable link came with the event. */
  jobsFallback: number;
  linkFallbacks: Partial<Record<HistoryLinkFallbackReason, number>>;
  apiCallsPerExecution: number | null;
  jobs: CaptureJobSummary[];
  jobApiCalls: number;
}

export interface CaptureResponse {
  ok: boolean;
  apiCalls: number;
  results: CaptureExecutionResult[];
  metrics: CaptureMetrics;
}
