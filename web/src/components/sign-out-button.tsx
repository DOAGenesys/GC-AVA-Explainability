'use client';

import { useState } from 'react';
import { useCapture } from './capture-provider';

/**
 * Signing out clears the session cookie, after which pending executions can no longer be archived,
 * so an active capture is stopped and drained first.
 */
export function SignOutButton() {
  const capture = useCapture();
  const [signingOut, setSigningOut] = useState(false);

  return (
    <form
      method="POST"
      action="/api/auth/logout"
      onSubmit={(event) => {
        if (!capture.locked && capture.pendingCount === 0 && !capture.flushing) return;
        event.preventDefault();
        const form = event.currentTarget;
        setSigningOut(true);
        void capture.stop().finally(() => form.submit());
      }}
    >
      <button type="submit" disabled={signingOut}>
        <span>{signingOut ? 'Archiving, then signing out…' : 'Sign out'}</span>
        <span aria-hidden="true">↗</span>
      </button>
    </form>
  );
}
