import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { buildSessionTimeline } from '@/lib/session-timeline';
import { parseTrace, type FlowExecutionTrace } from '@/server/genesys/ava';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/ava-execution-trace.json', import.meta.url), 'utf8'),
) as FlowExecutionTrace;

describe('buildSessionTimeline', () => {
  it('uses the Jobs trace to place each AVA tool after its triggering customer turn', () => {
    const timeline = buildSessionTimeline(parseTrace(fixture));

    expect(timeline.placedTools).toBe(3);
    expect(timeline.unplacedTools).toEqual([]);
    expect(timeline.source).toBe('trace');

    const compact = timeline.events.map((event) =>
      event.kind === 'tool' ? `tool:${event.call.toolName}` : event.kind,
    );
    expect(compact).toEqual([
      'ava',
      'customer',
      'tool:lookup_service_ticket',
      'ava',
      'customer',
      'tool:get_site_access_window',
      'ava',
      'customer',
      'tool:list_engineer_slots',
      'ava',
      'customer',
      'ava',
      'customer',
      'ava',
    ]);
  });

  it('returns an explicitly empty timeline when Jobs history is unavailable', () => {
    const timeline = buildSessionTimeline(null);

    expect(timeline.source).toBe('empty');
    expect(timeline.hasTrace).toBe(false);
    expect(timeline.events).toEqual([]);
    expect(timeline.placedTools).toBe(0);
  });
});
