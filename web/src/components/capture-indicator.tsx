'use client';

import Link from 'next/link';
import { useCapture } from './capture-provider';

/** Sidebar status while a capture runs, so it stays visible on every page. */
export function CaptureIndicator() {
  const capture = useCapture();
  const { connection, totals, pendingCount } = capture;
  if (!capture.locked && connection !== 'error' && pendingCount === 0) return null;

  const title =
    connection === 'live'
      ? 'Capturing'
      : connection === 'connecting'
        ? 'Connecting'
        : connection === 'error'
          ? 'Capture stopped'
          : 'Archiving pending';
  const flows = capture.activeFlowCount || capture.flows.length;
  const detail =
    connection === 'error'
      ? 'Open Sessions to restart'
      : [
          `${flows} ${flows === 1 ? 'flow' : 'flows'}`,
          `${totals.archived} archived`,
          pendingCount > 0 ? `${pendingCount} pending` : null,
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <Link href="/sessions" className={`capture-indicator is-${connection}`}>
      <span className="capture-indicator-dot" aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
    </Link>
  );
}
