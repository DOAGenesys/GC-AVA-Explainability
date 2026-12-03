import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { summarizeSessionTools, toolCallsFromTrace, toolCallsFromTurns } from '@/lib/session-tools';
import { parseStoredTurns, type TurnSession } from '@/lib/turn-evidence';
import { parseTrace, type FlowExecutionTrace } from '@/server/genesys/ava';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/ava-execution-trace.json', import.meta.url), 'utf8'),
) as FlowExecutionTrace;

describe('summarizeSessionTools', () => {
  it('groups calls per tool, busiest first, with failures and latency', () => {
    const tools = summarizeSessionTools([
      { toolName: 'lookup', kind: 'AVA tool', detail: null, failed: false, latencyMs: 300 },
      { toolName: 'notify', kind: 'Flow action', detail: 'custom', failed: true, latencyMs: null },
      { toolName: 'lookup', kind: 'AVA tool', detail: 'DataAction', failed: true, latencyMs: 100 },
      { toolName: 'lookup', kind: 'AVA tool', detail: null, failed: false, latencyMs: 900 },
    ]);
    expect(tools).toEqual([
      {
        toolName: 'lookup',
        kind: 'AVA tool',
        detail: 'DataAction',
        calls: 3,
        failures: 1,
        medianLatencyMs: 300,
        maxLatencyMs: 900,
      },
      {
        toolName: 'notify',
        kind: 'Flow action',
        detail: 'custom',
        calls: 1,
        failures: 1,
        medianLatencyMs: null,
        maxLatencyMs: null,
      },
    ]);
  });

  it('reads tool calls from an execution trace', () => {
    const tools = summarizeSessionTools(toolCallsFromTrace(parseTrace(fixture)));
    expect(tools.map((tool) => tool.toolName).sort()).toEqual([
      'get_site_access_window',
      'list_engineer_slots',
      'lookup_service_ticket',
    ]);
    expect(tools.every((tool) => tool.kind === 'AVA tool')).toBe(true);
  });

  it('reads tool calls from reporting turns', () => {
    const turns = parseStoredTurns(
      JSON.stringify([
        {
          key: 'k-1',
          toolCalls: [
            { toolName: 'lookup', status: 'Success', latencyMs: 120 },
            { toolName: 'lookup', status: 'Failure', latencyMs: 80 },
          ],
        },
      ]),
    );
    const session = { turns } as Pick<TurnSession, 'turns'> as TurnSession;
    expect(summarizeSessionTools(toolCallsFromTurns(session))).toEqual([
      {
        toolName: 'lookup',
        kind: 'AVA tool',
        detail: null,
        calls: 2,
        failures: 1,
        medianLatencyMs: 80,
        maxLatencyMs: 120,
      },
    ]);
  });
});
