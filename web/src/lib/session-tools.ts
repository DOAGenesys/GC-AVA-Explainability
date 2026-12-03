import type { ParsedTrace } from '@/server/genesys/ava';
import { isToolFailure, type TurnSession } from './turn-evidence';

export interface SessionToolCall {
  toolName: string;
  kind: 'AVA tool' | 'Flow action';
  detail: string | null;
  failed: boolean;
  latencyMs: number | null;
}

export interface SessionToolSummary {
  toolName: string;
  kind: SessionToolCall['kind'];
  detail: string | null;
  calls: number;
  failures: number;
  medianLatencyMs: number | null;
  maxLatencyMs: number | null;
}

export function toolCallsFromTrace(trace: ParsedTrace): SessionToolCall[] {
  return trace.toolCalls.map((call) => ({
    toolName: call.toolName,
    kind: call.source === 'ava' ? 'AVA tool' : 'Flow action',
    detail: call.category,
    failed: !call.succeeded,
    latencyMs: call.latencyMs,
  }));
}

export function toolCallsFromTurns(session: TurnSession): SessionToolCall[] {
  return session.turns.flatMap((turn) =>
    turn.toolCalls.map((call) => ({
      toolName: call.toolName,
      kind: 'AVA tool' as const,
      detail: call.toolType,
      failed: isToolFailure(call),
      latencyMs: call.latencyMs,
    })),
  );
}

/** One row per tool, busiest first, so a session's tool behaviour reads at a glance. */
export function summarizeSessionTools(calls: SessionToolCall[]): SessionToolSummary[] {
  const groups = new Map<string, { first: SessionToolCall; all: SessionToolCall[] }>();
  for (const call of calls) {
    const key = `${call.kind}|${call.toolName}`;
    const group = groups.get(key);
    if (group) group.all.push(call);
    else groups.set(key, { first: call, all: [call] });
  }
  return [...groups.values()]
    .map(({ first, all }) => {
      const latencies = all
        .map((call) => call.latencyMs)
        .filter((ms): ms is number => ms != null)
        .sort((a, b) => a - b);
      return {
        toolName: first.toolName,
        kind: first.kind,
        detail: all.find((call) => call.detail)?.detail ?? null,
        calls: all.length,
        failures: all.filter((call) => call.failed).length,
        medianLatencyMs:
          latencies.length > 0 ? (latencies[Math.ceil(latencies.length / 2) - 1] ?? null) : null,
        maxLatencyMs: latencies.at(-1) ?? null,
      };
    })
    .sort(
      (a, b) =>
        b.calls - a.calls || b.failures - a.failures || a.toolName.localeCompare(b.toolName),
    );
}
