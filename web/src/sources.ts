/**
 * Human-readable source names, fetched once per ID from `GET /v1/sources/{id}` and cached for
 * the page load. Raw IDs are never the visible name; they stay in the source drawer.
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

/** Plain names for the household inputs and the regional model. */
const PLAIN: Record<string, string> = {
  'input.demo': 'Example',
  'input.user': 'Your entry',
  'cams.model': 'Regional model (CAMS)',
};

/** True when the pill name is the app's own wording (translated), not a publisher's name. */
export function isOwnName(id: string): boolean {
  return id in PLAIN;
}

/** The plain pill label: station readings carry their recorded date; inputs say whose they are. */
export function plainSourceName(source: Source, recordedOn?: string): string {
  if (source.id.startsWith('obs.')) return recordedOn ? `CPCB/DPCC station · ${recordedOn}` : 'CPCB/DPCC station';
  return PLAIN[source.id] ?? shortName(source);
}
