'use client';

import { useSyncExternalStore } from 'react';

type LocalTimeFormat = 'datetime' | 'time' | 'time-ms';

const FORMATS: Record<LocalTimeFormat, Intl.DateTimeFormatOptions> = {
  datetime: {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  },
  time: { hour: '2-digit', minute: '2-digit', second: '2-digit' },
  'time-ms': { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 },
};

function subscribeToNothing() {
  return () => undefined;
}

/**
 * A timestamp in the viewer's time zone and locale.
 *
 * The server cannot know either, so the server render and the hydration pass both use a fixed
 * UTC rendering, and the browser replaces it with local time straight after hydration.
 */
export function LocalTime({
  value,
  format = 'datetime',
}: {
  value: string | null | undefined;
  format?: LocalTimeFormat;
}) {
  const inBrowser = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const parsed = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return <>—</>;

  const date = new Date(parsed);
  const text = inBrowser
    ? date.toLocaleString(undefined, FORMATS[format])
    : date.toLocaleString('en-US', { ...FORMATS[format], timeZone: 'UTC' });
  return <time dateTime={date.toISOString()}>{text}</time>;
}
