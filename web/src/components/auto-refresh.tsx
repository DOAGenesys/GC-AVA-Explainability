'use client';

import { useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { LocalTime } from './local-time';

const REFRESH_INTERVAL_MS = 10_000;

/** Re-renders the current page every few seconds while it is visible, and on return to the tab. */
export function AutoRefresh({ renderedAt }: { renderedAt: string }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const refreshingRef = useRef(false);

  useEffect(() => {
    refreshingRef.current = refreshing;
  }, [refreshing]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible' || refreshingRef.current) return;
      startTransition(() => router.refresh());
    };
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [router]);

  return (
    <span className={refreshing ? 'auto-refresh is-refreshing' : 'auto-refresh'}>
      <span aria-hidden="true" />
      Updated <LocalTime value={renderedAt} format="time" />
    </span>
  );
}
