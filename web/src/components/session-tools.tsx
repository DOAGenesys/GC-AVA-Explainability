import type { SessionToolSummary } from '@/lib/session-tools';
import { DataTable } from './data-table';
import { Card, Pill, formatMs } from './ui';

function Latency({ tool }: { tool: SessionToolSummary }) {
  if (tool.medianLatencyMs == null) return <>—</>;
  if (tool.calls === 1 || tool.maxLatencyMs === tool.medianLatencyMs) {
    return <>{formatMs(tool.medianLatencyMs)}</>;
  }
  return (
    <>
      {formatMs(tool.medianLatencyMs)}
      <small className="tool-latency-max"> · max {formatMs(tool.maxLatencyMs)}</small>
    </>
  );
}

/** Every tool the session used, with how each one ended; the calls themselves sit in the conversation. */
export function SessionTools({ tools, source }: { tools: SessionToolSummary[]; source: string }) {
  const calls = tools.reduce((sum, tool) => sum + tool.calls, 0);
  const failures = tools.reduce((sum, tool) => sum + tool.failures, 0);
  return (
    <Card
      title="Tools"
      subtitle={`${calls} ${calls === 1 ? 'call' : 'calls'} across ${tools.length} ${
        tools.length === 1 ? 'tool' : 'tools'
      }, from ${source}. Each call appears in context in the conversation below.`}
      action={
        failures > 0 ? (
          <Pill tone="bad">{failures} failed</Pill>
        ) : (
          <Pill tone="good">All succeeded</Pill>
        )
      }
    >
      <DataTable label="Tools used in this session">
        <table>
          <thead>
            <tr>
              <th scope="col">Tool</th>
              <th scope="col">Type</th>
              <th scope="col" className="num">
                Calls
              </th>
              <th scope="col" className="num">
                Failed
              </th>
              <th scope="col" className="num">
                Median latency
              </th>
            </tr>
          </thead>
          <tbody>
            {tools.map((tool) => (
              <tr key={`${tool.kind}|${tool.toolName}`}>
                <td>
                  <strong className="tool-name-cell">{tool.toolName}</strong>
                  {tool.detail ? <small className="tool-name-detail">{tool.detail}</small> : null}
                </td>
                <td>
                  <Pill tone={tool.kind === 'AVA tool' ? 'info' : 'neutral'}>{tool.kind}</Pill>
                </td>
                <td className="num">{tool.calls}</td>
                <td className="num">
                  {tool.failures > 0 ? <span className="tool-failures">{tool.failures}</span> : '—'}
                </td>
                <td className="num">
                  <Latency tool={tool} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTable>
    </Card>
  );
}
