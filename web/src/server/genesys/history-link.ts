import 'server-only';

import type { HistoryLinkFallbackReason } from '@/lib/capture-contract';
import { isGenesysApiHost } from '../config';
import { logger } from '../logger';
import type { FlowExecutionTrace } from './ava';

/**
 * Retrieval through the pre-signed link a flow completion event carries (`executionHistoryUri`).
 *
 * The link serves the same document the Jobs API would, byte for byte, from the region's download
 * host, so a trace costs no Platform API call at all. Because the browser relays the link, the
 * server only fetches it from the signed-in user's own regional download host, refuses redirects,
 * caps the size, and checks the document describes the execution it was claimed for.
 */

const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Validation traces were tens of kilobytes; the cap only bounds a broken or hostile response. */
const MAX_HISTORY_BYTES = 25 * 1024 * 1024;

export type HistoryLinkCheck =
  { ok: true; url: URL } | { ok: false; reason: HistoryLinkFallbackReason };

export type HistoryLinkDownload =
  | { ok: true; trace: FlowExecutionTrace; bytes: number }
  | { ok: false; reason: HistoryLinkFallbackReason; status?: number };

/** `api.mypurecloud.de` serves its signed downloads from `api-downloads.mypurecloud.de`. */
export function historyDownloadHost(regionHost: string): string | null {
  return isGenesysApiHost(regionHost) ? `api-downloads.${regionHost.slice('api.'.length)}` : null;
}

export function checkHistoryLink(
  link: { historyUri?: string; historyUriExpiresAtMs?: number },
  regionHost: string | null,
  nowMs: number,
): HistoryLinkCheck {
  const downloadHost = regionHost ? historyDownloadHost(regionHost) : null;
  if (!downloadHost) return { ok: false, reason: 'no_region' };

  let url: URL;
  try {
    url = new URL(link.historyUri ?? '');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    return { ok: false, reason: 'invalid' };
  }
  if (url.hostname !== downloadHost) return { ok: false, reason: 'host' };
  if (link.historyUriExpiresAtMs !== undefined && link.historyUriExpiresAtMs <= nowMs) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, url };
}

async function readCapped(res: Response, limit: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return '';

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function sameId(value: unknown, expected: string): boolean {
  return typeof value === 'string' && value.toLowerCase() === expected.toLowerCase();
}

export async function downloadHistoryFromLink(
  url: URL,
  expected: { executionId: string; flowId: string },
): Promise<HistoryLinkDownload> {
  const fail = (reason: HistoryLinkFallbackReason, status?: number): HistoryLinkDownload => {
    logger.warn('capture.history_link.fallback', {
      executionId: expected.executionId,
      reason,
      status,
    });
    return { ok: false, reason, status };
  };

  let text: string | null;
  try {
    // No Authorization header: the link is pre-signed, and a token must never reach a URL the
    // browser supplied.
    const res = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      return fail('status', res.status);
    }
    text = await readCapped(res, MAX_HISTORY_BYTES);
  } catch (err) {
    logger.warn('capture.history_link.network', {
      executionId: expected.executionId,
      name: (err as Error)?.name,
    });
    return { ok: false, reason: 'network' };
  }
  if (text === null) return fail('too_large');

  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return fail('not_json');
  }
  const flow =
    doc !== null && typeof doc === 'object' ? (doc as { flow?: unknown }).flow : undefined;
  if (flow === null || typeof flow !== 'object' || Array.isArray(flow)) return fail('not_json');

  const { executionId, flowId } = flow as { executionId?: unknown; flowId?: unknown };
  if (!sameId(executionId, expected.executionId) || !sameId(flowId, expected.flowId)) {
    return fail('mismatch');
  }
  return { ok: true, trace: doc as FlowExecutionTrace, bytes: text.length };
}
