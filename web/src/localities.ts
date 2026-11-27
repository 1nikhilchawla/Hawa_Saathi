/**
 * Localities the household can choose, read from `data/stations.json` (the same file the server
 * matches against). Labels only; station matching and distances come from the API.
 */
import stations from '../../data/stations.json';
import type { Lang } from './copy';

/** One selectable locality. */
export interface LocalityOption {
  id: string;
  label: string;
}

/** Every locality in display order, labelled in the selected language. */
export function localityOptions(lang: Lang): LocalityOption[] {
  return stations.localities.map((loc) => ({ id: loc.id, label: lang === 'hi' ? loc.label_hi : loc.label_en }));
}

/** The label for a locality ID, or null when none is chosen yet. */
export function localityLabel(id: string, lang: Lang): string | null {
  return localityOptions(lang).find((loc) => loc.id === id)?.label ?? null;
}
