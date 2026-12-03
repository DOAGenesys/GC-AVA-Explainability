import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db, retrieveMock, identityMock } = vi.hoisted(() => ({
  db: {
    assertDatabaseConfigured: vi.fn(),
    claimExecutions: vi.fn(),
    upsertCapturedSession: vi.fn(),
    upsertExecution: vi.fn(),
    recordCaptureRun: vi.fn(),
  },
  retrieveMock: vi.fn(),
  identityMock: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => db);
vi.mock('@/server/genesys/oauth', () => ({
  currentGenesysIdentity: identityMock,
  getAccessToken: vi.fn(),
}));
vi.mock('@/server/genesys/ava', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/genesys/ava')>()),
  retrieveExecutionHistories: retrieveMock,
}));

import { captureExecutions } from '@/server/capture';
import type { CaptureTriple } from '@/server/capture/helpers';

const FLOW_ID = '56155fa0-92cd-574b-b7cf-0fafad91fd2f';
const CONVERSATION_ID = '33b6e980-095b-51a7-ae3e-02be439ac4bc';
const LINKED_ID = '5c1550fd-dbb7-5da1-b337-25b42af123d7';
const SECOND_LINKED_ID = '6d2661fe-ecc8-4eb2-8448-36c53bf234e8';
const UNLINKED_ID = 'e56de3cf-1e40-5b6b-aad3-4a6b2b575c7f';
const FAKE_HISTORY_URI =
  'https://api-downloads.mypurecloud.de/fake/history.json?Signature=placeholder';

function historyDoc(executionId: string) {
  return {
    flow: {
      executionId,
      flowId: FLOW_ID,
      flowName: 'Test flow',
      conversationId: CONVERSATION_ID,
      startDateTime: '2026-12-03T12:00:00.000Z',
      endDateTime: '2026-12-03T12:00:05.000Z',
      execution: [],
    },
  };
}

function triple(executionId: string, historyUri?: string): CaptureTriple {
  return {
    executionId,
    flowId: FLOW_ID,
    conversationId: CONVERSATION_ID,
    ...(historyUri ? { historyUri, historyUriExpiresAtMs: Date.now() + 600_000 } : {}),
  };
}

beforeEach(() => {
  db.claimExecutions.mockImplementation(
    async (records: CaptureTriple[]) => new Set(records.map((r) => r.executionId)),
  );
  db.upsertCapturedSession.mockImplementation(
    async (record: { executionId: string }) => record.executionId,
  );
  identityMock.mockResolvedValue({ username: 'Test', regionHost: 'api.mypurecloud.de' });
  retrieveMock.mockImplementation(async (ids: string[]) => ({
    executions: ids.map((executionId) => ({
      executionId,
      trace: historyDoc(executionId),
      bytes: 100,
      noHistory: false,
      statusCode: '200',
    })),
    jobs: [{ size: ids.length, accepted: true, apiCalls: 2 }],
    jobApiCalls: 2,
    apiCallsPerExecution: 2 / ids.length,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL) => {
      const executionId = input.searchParams.get('execution') ?? LINKED_ID;
      return new Response(JSON.stringify(historyDoc(executionId)), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('captureExecutions', () => {
  it('archives linked executions without a single Platform API call', async () => {
    const response = await captureExecutions([
      triple(LINKED_ID, `${FAKE_HISTORY_URI}&execution=${LINKED_ID}`),
      triple(SECOND_LINKED_ID, `${FAKE_HISTORY_URI}&execution=${SECOND_LINKED_ID}`),
    ]);

    expect(retrieveMock).not.toHaveBeenCalled();
    expect(response.apiCalls).toBe(0);
    expect(response.metrics).toMatchObject({
      fetched: 2,
      archived: 2,
      directDownloads: 2,
      jobsFallback: 0,
      apiCallsPerExecution: 0,
    });
    expect(response.results.map((r) => r.retrievalMethod)).toEqual(['event-uri', 'event-uri']);
    expect(db.upsertExecution).toHaveBeenCalledWith(
      expect.objectContaining({ retrievalStatus: 'ARCHIVED', apiCallsPerExecution: 0 }),
    );
  });

  it('sends only executions without a usable link to Jobs', async () => {
    const response = await captureExecutions([
      triple(LINKED_ID, `${FAKE_HISTORY_URI}&execution=${LINKED_ID}`),
      triple(UNLINKED_ID),
    ]);

    expect(retrieveMock).toHaveBeenCalledTimes(1);
    expect(retrieveMock.mock.calls[0]?.[0]).toEqual([UNLINKED_ID]);
    expect(response.metrics).toMatchObject({
      archived: 2,
      directDownloads: 1,
      jobsFallback: 1,
      apiCallsPerExecution: 1,
    });
  });

  it('falls back to Jobs when the link serves a different execution', async () => {
    const response = await captureExecutions([
      triple(LINKED_ID, `${FAKE_HISTORY_URI}&execution=${UNLINKED_ID}`),
    ]);

    expect(retrieveMock.mock.calls[0]?.[0]).toEqual([LINKED_ID]);
    expect(response.metrics.linkFallbacks).toEqual({ mismatch: 1 });
    expect(response.results[0]).toMatchObject({ status: 'archived', retrievalMethod: 'jobs' });
  });

  it('never fetches a link outside the signed-in region', async () => {
    await captureExecutions([
      triple(LINKED_ID, 'https://api-downloads.mypurecloud.ie/fake/history.json'),
    ]);

    expect(fetch).not.toHaveBeenCalled();
    expect(retrieveMock.mock.calls[0]?.[0]).toEqual([LINKED_ID]);
  });

  it('keeps the link out of everything it persists', async () => {
    await captureExecutions([triple(LINKED_ID, `${FAKE_HISTORY_URI}&execution=${LINKED_ID}`)]);

    const persisted = JSON.stringify([
      db.upsertExecution.mock.calls,
      db.upsertCapturedSession.mock.calls,
      db.recordCaptureRun.mock.calls,
    ]);
    expect(persisted).not.toContain('Signature=placeholder');
    expect(persisted).not.toContain('api-downloads');
  });
});
