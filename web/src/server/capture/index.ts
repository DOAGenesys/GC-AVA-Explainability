import 'server-only';

import type {
  CaptureExecutionResult,
  CaptureExecutionStatus,
  CaptureMetrics,
  CaptureResponse,
  CaptureRetrievalMethod,
  HistoryLinkFallbackReason,
} from '@/lib/capture-contract';
import {
  assertDatabaseConfigured,
  claimExecutions,
  recordCaptureRun,
  upsertCapturedSession,
  upsertExecution,
} from '../db';
import {
  parseTrace,
  retrieveExecutionHistories,
  type JobMeta,
  type RetrievalOutcome,
  type RetrievedExecution,
} from '../genesys/ava';
import { checkHistoryLink, downloadHistoryFromLink } from '../genesys/history-link';
import { newBudget, type Identity } from '../genesys/http';
import { currentGenesysIdentity } from '../genesys/oauth';
import { logger } from '../logger';
import { dedupeCaptureTriples, type CaptureTriple } from './helpers';

const USER_IDENTITY: Identity = { kind: 'user' };

async function archiveRetrieved(
  event: CaptureTriple,
  execution: RetrievedExecution,
  method: CaptureRetrievalMethod,
  apiCallsPerExecution: number,
): Promise<CaptureExecutionResult> {
  const trace = execution.trace ? parseTrace(execution.trace) : null;
  let status: CaptureExecutionStatus;
  if (execution.noHistory) status = 'no_history';
  else if (trace) status = 'archived';
  else status = 'download_failed';

  const sessionId =
    status === 'archived' || status === 'no_history'
      ? await upsertCapturedSession({
          executionId: execution.executionId,
          flowId: trace?.flowId ?? event.flowId,
          conversationId: trace?.conversationId ?? event.conversationId,
          trace,
          noHistory: execution.noHistory,
        })
      : undefined;

  await upsertExecution({
    executionId: execution.executionId,
    flowId: trace?.flowId ?? event.flowId,
    conversationId: trace?.conversationId ?? event.conversationId,
    sessionId: sessionId ?? null,
    retrievalStatus: execution.noHistory ? 'NO_HISTORY' : trace ? 'ARCHIVED' : 'DOWNLOAD_FAILED',
    jobsStatusCode: execution.statusCode,
    apiCallsPerExecution,
    bytes: execution.bytes,
    trace,
    rawTrace: execution.trace,
  });

  return {
    executionId: execution.executionId,
    status,
    jobsStatusCode: execution.statusCode,
    retrievalMethod: method,
    bytes: execution.bytes > 0 ? execution.bytes : undefined,
    sessionId,
  };
}

/**
 * Archive execution histories for event-supplied pointers.
 *
 * Each completion event carries a pre-signed link to its own history, so the default path costs no
 * Platform API call. Only events without a usable link (absent, expired, foreign host, failed or
 * mismatched download) go to the Jobs API, which costs at least two calls per batch of ten.
 *
 * Settled rows (ARCHIVED or NO_HISTORY) are skipped without spending anything. Transient failures
 * are recorded as DOWNLOAD_FAILED so a later retry can succeed.
 */
export async function captureExecutions(triples: CaptureTriple[]): Promise<CaptureResponse> {
  assertDatabaseConfigured();
  const startedAt = new Date();
  const budget = newBudget();

  const { unique, duplicateExecutionIds } = dedupeCaptureTriples(triples);
  const claimed = await claimExecutions(unique);

  const results: CaptureExecutionResult[] = [];
  for (const executionId of duplicateExecutionIds) {
    results.push({
      executionId,
      status: 'skipped_duplicate',
      jobsStatusCode: null,
    });
  }

  const toFetch: CaptureTriple[] = [];
  for (const triple of unique) {
    if (!claimed.has(triple.executionId)) {
      results.push({
        executionId: triple.executionId,
        status: 'skipped_settled',
        jobsStatusCode: null,
      });
    } else {
      toFetch.push(triple);
    }
  }

  const linkFallbacks: Partial<Record<HistoryLinkFallbackReason, number>> = {};
  let jobsQueue = toFetch;
  let directDownloads = 0;

  if (toFetch.some((triple) => triple.historyUri)) {
    const regionHost = (await currentGenesysIdentity())?.regionHost ?? null;
    const nowMs = Date.now();
    const attempts = await Promise.all(
      toFetch.map(async (triple) => {
        if (!triple.historyUri) return { triple, download: null };
        const checked = checkHistoryLink(triple, regionHost, nowMs);
        return {
          triple,
          download: checked.ok ? await downloadHistoryFromLink(checked.url, triple) : checked,
        };
      }),
    );

    jobsQueue = [];
    for (const { triple, download } of attempts) {
      if (download?.ok) {
        directDownloads += 1;
        results.push(
          await archiveRetrieved(
            triple,
            {
              executionId: triple.executionId,
              trace: download.trace,
              bytes: download.bytes,
              noHistory: false,
              statusCode: null,
            },
            'event-uri',
            0,
          ),
        );
        continue;
      }
      if (download) linkFallbacks[download.reason] = (linkFallbacks[download.reason] ?? 0) + 1;
      jobsQueue.push(triple);
    }
  }

  let outcomeJobs: JobMeta[] = [];
  let jobApiCalls = 0;

  if (jobsQueue.length > 0) {
    const tripleByExecution = new Map(jobsQueue.map((triple) => [triple.executionId, triple]));
    let outcome: RetrievalOutcome;
    try {
      outcome = await retrieveExecutionHistories(
        jobsQueue.map((triple) => triple.executionId),
        USER_IDENTITY,
        budget,
      );
    } catch (cause) {
      await Promise.all(
        jobsQueue.map((event) =>
          upsertExecution({
            executionId: event.executionId,
            flowId: event.flowId,
            conversationId: event.conversationId,
            sessionId: null,
            retrievalStatus: 'DOWNLOAD_FAILED',
            jobsStatusCode: null,
            apiCallsPerExecution: null,
            bytes: 0,
            trace: null,
            rawTrace: null,
          }),
        ),
      );
      throw cause;
    }
    outcomeJobs = outcome.jobs;
    jobApiCalls = outcome.jobApiCalls;

    for (const execution of outcome.executions) {
      const event = tripleByExecution.get(execution.executionId);
      if (!event) continue;
      results.push(await archiveRetrieved(event, execution, 'jobs', outcome.apiCallsPerExecution));
    }
  }

  const archived = results.filter((row) => row.status === 'archived').length;
  const noHistory = results.filter((row) => row.status === 'no_history').length;
  const downloadFailed = results.filter((row) => row.status === 'download_failed').length;
  const skippedSettled = results.filter((row) => row.status === 'skipped_settled').length;
  const apiCallsPerExecution = toFetch.length > 0 ? jobApiCalls / toFetch.length : null;

  const metrics: CaptureMetrics = {
    requested: triples.length,
    deduped: duplicateExecutionIds.length,
    skippedSettled,
    fetched: toFetch.length,
    archived,
    noHistory,
    downloadFailed,
    directDownloads,
    jobsFallback: jobsQueue.length,
    linkFallbacks,
    apiCallsPerExecution,
    jobs: outcomeJobs,
    jobApiCalls,
  };

  try {
    await recordCaptureRun({
      kind: 'capture',
      startedAt,
      ok: true,
      apiCalls: budget.calls,
      rateLimited: budget.rateLimited,
      executionsDiscovered: toFetch.length,
      executionsRetrieved: archived,
      executionsNoHistory: noHistory,
      apiCallsPerExecution,
      detail: {
        executionIds: unique.map((triple) => triple.executionId),
        requested: triples.length,
        deduped: duplicateExecutionIds.length,
        skippedSettled,
        downloadFailed,
        directDownloads,
        jobsFallback: jobsQueue.length,
        linkFallbacks,
        jobs: outcomeJobs,
        jobApiCalls,
        byPath: budget.byPath,
      },
    });
  } catch (err) {
    logger.error('capture.ingest_run.failed', { message: (err as Error)?.message });
    return { ok: false, apiCalls: budget.calls, results, metrics };
  }

  return { ok: true, apiCalls: budget.calls, results, metrics };
}
