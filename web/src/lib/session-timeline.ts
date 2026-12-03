import type { AvaConversationTurn, ParsedTrace, ToolCall } from '@/server/genesys/ava';

export type SessionTimelineEvent =
  | {
      id: string;
      kind: 'customer' | 'ava';
      text: string;
      at: string | null;
    }
  | {
      id: string;
      kind: 'tool';
      call: ToolCall;
    };

export interface SessionTimeline {
  events: SessionTimelineEvent[];
  unplacedTools: ToolCall[];
  flowTools: ToolCall[];
  avaTraceTurns: number;
  avaTools: number;
  placedTools: number;
  source: 'trace' | 'empty';
  hasTrace: boolean;
  truncated: boolean;
}

function appendTraceTurn(
  events: SessionTimelineEvent[],
  turn: AvaConversationTurn,
  toolByOrdinal: Map<number, ToolCall>,
  placed: Set<number>,
): void {
  if (turn.customerText) {
    events.push({
      id: `trace:${turn.ordinal}:customer`,
      kind: 'customer',
      text: turn.customerText,
      at: turn.customerAt,
    });
  }

  for (const ordinal of turn.toolOrdinals) {
    const call = toolByOrdinal.get(ordinal);
    if (!call) continue;
    placed.add(call.ordinal);
    events.push({ id: `trace:${turn.ordinal}:tool:${call.ordinal}`, kind: 'tool', call });
  }

  if (turn.avaText) {
    events.push({
      id: `trace:${turn.ordinal}:ava`,
      kind: 'ava',
      text: turn.avaText,
      at: turn.avaAt,
    });
  }
}

/** Build the conversation and tool timeline exclusively from the execution history. */
export function buildSessionTimeline(trace: ParsedTrace | null): SessionTimeline {
  const events: SessionTimelineEvent[] = [];
  const toolByOrdinal = new Map(trace?.toolCalls.map((call) => [call.ordinal, call]) ?? []);
  const avaTools = trace?.toolCalls.filter((call) => call.source === 'ava') ?? [];
  const flowTools = trace?.toolCalls.filter((call) => call.source === 'flow') ?? [];
  const placed = new Set<number>();

  for (const turn of trace?.avaTurns ?? []) {
    appendTraceTurn(events, turn, toolByOrdinal, placed);
  }

  return {
    events,
    unplacedTools: avaTools.filter((call) => !placed.has(call.ordinal)),
    flowTools,
    avaTraceTurns: trace?.avaTurns.length ?? 0,
    avaTools: avaTools.length,
    placedTools: placed.size,
    source: trace ? 'trace' : 'empty',
    hasTrace: Boolean(trace),
    truncated: trace?.truncated ?? false,
  };
}
