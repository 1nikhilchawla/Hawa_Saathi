/**
 * Human-readable source names, fetched once per ID from `GET /v1/sources/{id}` and cached for
 * the page load. Raw IDs are never shown to people.
 */
import { fetchSource, type Source } from './api';

const cache = new Map<string, Promise<Source | null>>();

/** Fetch (once) the source record for an ID; resolves to null when unavailable. */
export function loadSource(id: string): Promise<Source | null> {
  let hit = cache.get(id);
  if (hit === undefined) {
    hit = fetchSource(id).catch(() => null);
    cache.set(id, hit);
  }
  return hit;
}

/** A short display name: the publisher up to its first separator. */
export function shortName(source: Source): string {
  const first = source.publisher.split(/[;(]/)[0]?.trim() ?? source.publisher;
  return first.length > 48 ? `${first.slice(0, 45)}…` : first;
}
