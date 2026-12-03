import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  checkHistoryLink,
  downloadHistoryFromLink,
  historyDownloadHost,
} from '@/server/genesys/history-link';

const EXECUTION_ID = '5c1550fd-dbb7-5da1-b337-25b42af123d7';
const FLOW_ID = '56155fa0-92cd-574b-b7cf-0fafad91fd2f';
const REGION_HOST = 'api.mypurecloud.de';
const FAKE_HISTORY_URI =
  'https://api-downloads.mypurecloud.de/fake/history.json?Signature=placeholder';
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);

function historyDoc(overrides: Record<string, unknown> = {}) {
  return { flow: { executionId: EXECUTION_ID, flowId: FLOW_ID, execution: [], ...overrides } };
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('historyDownloadHost', () => {
  it('maps a Genesys API host to its download host and refuses anything else', () => {
    expect(historyDownloadHost(REGION_HOST)).toBe('api-downloads.mypurecloud.de');
    expect(historyDownloadHost('api.example.com')).toBeNull();
  });
});

describe('checkHistoryLink', () => {
  it('accepts a link on the signed-in region download host', () => {
    const checked = checkHistoryLink(
      { historyUri: FAKE_HISTORY_URI, historyUriExpiresAtMs: NOW + 1000 },
      REGION_HOST,
      NOW,
    );
    expect(checked.ok).toBe(true);
  });

  it('refuses hosts other than the region download host, so the server cannot be pointed elsewhere', () => {
    for (const historyUri of [
      'https://api-downloads.mypurecloud.ie/fake/history.json',
      'https://api-downloads.mypurecloud.de.attacker.test/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/x',
    ]) {
      expect(checkHistoryLink({ historyUri }, REGION_HOST, NOW)).toEqual({
        ok: false,
        reason: 'host',
      });
    }
  });

  it('refuses non-https links, credentials and explicit ports', () => {
    for (const historyUri of [
      'http://api-downloads.mypurecloud.de/x',
      'https://user:pass@api-downloads.mypurecloud.de/x',
      'https://api-downloads.mypurecloud.de:8443/x',
      'not a url',
    ]) {
      expect(checkHistoryLink({ historyUri }, REGION_HOST, NOW)).toEqual({
        ok: false,
        reason: 'invalid',
      });
    }
  });

  it('skips expired links and sessions without a known region', () => {
    expect(
      checkHistoryLink(
        { historyUri: FAKE_HISTORY_URI, historyUriExpiresAtMs: NOW },
        REGION_HOST,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'expired' });
    expect(checkHistoryLink({ historyUri: FAKE_HISTORY_URI }, null, NOW)).toEqual({
      ok: false,
      reason: 'no_region',
    });
  });
});

describe('downloadHistoryFromLink', () => {
  const url = new URL(FAKE_HISTORY_URI);
  const expected = { executionId: EXECUTION_ID, flowId: FLOW_ID };

  it('downloads without credentials and refuses redirects', async () => {
    const fetchMock = stubFetch(new Response(JSON.stringify(historyDoc()), { status: 200 }));
    const download = await downloadHistoryFromLink(url, expected);

    expect(download.ok).toBe(true);
    if (download.ok) expect(download.trace.flow?.executionId).toBe(EXECUTION_ID);
    const init = (fetchMock.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).has('authorization')).toBe(false);
  });

  it('rejects a document that describes a different execution or flow', async () => {
    stubFetch(
      new Response(
        JSON.stringify(historyDoc({ executionId: '00000000-0000-4000-8000-000000000000' })),
      ),
    );
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({
      ok: false,
      reason: 'mismatch',
    });

    stubFetch(
      new Response(JSON.stringify(historyDoc({ flowId: '00000000-0000-4000-8000-000000000000' }))),
    );
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({ reason: 'mismatch' });
  });

  it('reports expired or refused links by status and non-history bodies as not_json', async () => {
    stubFetch(new Response('denied', { status: 403 }));
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({
      ok: false,
      reason: 'status',
      status: 403,
    });

    stubFetch(new Response('<html></html>', { status: 200 }));
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({ reason: 'not_json' });

    stubFetch(new Response(JSON.stringify({ entities: [] }), { status: 200 }));
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({ reason: 'not_json' });
  });

  it('refuses a response that declares more than the size cap', async () => {
    stubFetch(
      new Response('{}', { status: 200, headers: { 'content-length': String(26 * 1024 * 1024) } }),
    );
    expect(await downloadHistoryFromLink(url, expected)).toMatchObject({ reason: 'too_large' });
  });

  it('turns transport failures into a network fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    expect(await downloadHistoryFromLink(url, expected)).toEqual({ ok: false, reason: 'network' });
  });
});
