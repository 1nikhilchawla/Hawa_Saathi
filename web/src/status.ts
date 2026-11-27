/**
 * AI and live-data status from `GET /v1/status`: fetched on page load and again after every AI
 * response, so a provider failure shows on the chip instead of failing silently (G-3). Names
 * only: the server never returns a key.
 */
import { useEffect, useState } from 'react';
import { AI_RESPONSE_EVENT, fetchStatus, type Status } from './api';

let pending: Promise<Status | null> | null = null;
const listeners = new Set<(status: Status | null) => void>();

/** Load the status once; resolves to null when the server is unreachable. */
export function loadStatus(): Promise<Status | null> {
  pending ??= fetchStatus().catch(() => null);
  return pending;
}

/** Fetch the status again and tell every mounted chip. */
export function refreshStatus(): Promise<Status | null> {
  pending = null;
  const next = loadStatus();
  void next.then((status) => {
    for (const listener of listeners) listener(status);
  });
  return next;
}

if (typeof window !== 'undefined') {
  window.addEventListener(AI_RESPONSE_EVENT, () => {
    void refreshStatus();
  });
}

/** The status, or null while loading or offline. */
export function useStatus(): Status | null {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    let live = true;
    const listener = (s: Status | null) => {
      if (live) setStatus(s);
    };
    listeners.add(listener);
    void loadStatus().then(listener);
    return () => {
      live = false;
      listeners.delete(listener);
    };
  }, []);
  return status;
}

/** One line saying who writes the answers, and whether the AI is failing right now. */
export function aiStatusText(status: Status | null): string {
  if (status === null) return 'AI status unavailable — answers use checked templates';
  if (!status.providerEnabled) return 'AI off — answers use checked templates';
  const last = status.lastProvider;
  if (last && last.outcome !== 'ok') return 'AI unavailable right now — showing checked answers';
  return 'AI on — wording is AI-written, then checked';
}
