/**
 * AI and live-data status from `GET /v1/status`, fetched once per page load. Names only: the
 * server never returns a key.
 */
import { useEffect, useState } from 'react';
import { fetchStatus, type Status } from './api';

let pending: Promise<Status | null> | null = null;

/** Load the status once; resolves to null when the server is unreachable. */
export function loadStatus(): Promise<Status | null> {
  pending ??= fetchStatus().catch(() => null);
  return pending;
}

/** The status, or null while loading or offline. */
export function useStatus(): Status | null {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    let live = true;
    void loadStatus().then((s) => {
      if (live) setStatus(s);
    });
    return () => {
      live = false;
    };
  }, []);
  return status;
}

/** One line saying who writes the answers. */
export function aiStatusText(status: Status | null): string {
  if (status === null) return 'AI status unavailable — answers use checked templates';
  return status.providerEnabled ? 'AI on — wording is AI-written, then checked' : 'AI off — answers use checked templates';
}
