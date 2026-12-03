'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Charts, on the brand palette. Neutrals carry the field and the accent colours are reserved for
 * the things that need attention, so a chart's colour is never decorative: orange means a
 * failure, azure and navy are the informational series.
 */

const NAVY = '#152550';
const ORANGE = '#ff451a';
const AZURE = '#2243a2';

const AXIS = { stroke: '#8a97b0', fontSize: 11 } as const;
const GRID = '#e3e0d9';

const TOOLTIP_STYLE = {
  border: '1px solid #cfd8e3',
  borderRadius: 10,
  fontSize: 12,
  fontFamily: 'Roboto, Arial, sans-serif',
  boxShadow: '0 8px 24px rgba(21,37,80,0.1)',
} as const;

export function ToolBars({
  data,
}: {
  data: { toolName: string; calls: number; failures: number }[];
}) {
  const summary = data
    .map((item) => `${item.toolName}: ${item.calls} calls, ${item.failures} failures`)
    .join(', ');
  return (
    <div
      className="chart-wrap"
      style={{ height: Math.max(200, data.length * 42) }}
      role="img"
      aria-label={`Tool call volume and failures. ${summary}`}
    >
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 22 }} barSize={16}>
          <CartesianGrid stroke={GRID} horizontal={false} />
          <XAxis type="number" {...AXIS} allowDecimals={false} />
          <YAxis type="category" dataKey="toolName" width={190} {...AXIS} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Legend
            formatter={(value: string) => (
              <span style={{ color: NAVY, fontSize: 12 }}>{value}</span>
            )}
          />
          <Bar dataKey="calls" name="Calls" fill={AZURE} radius={[0, 4, 4, 0]} />
          <Bar dataKey="failures" name="Failures" fill={ORANGE} radius={[0, 4, 4, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
