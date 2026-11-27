/**
 * The badge on every AI-produced block (ALIGN-04 G-4): who wrote it and from how many checked
 * sources. The count is the distinct source IDs the server attached to the answer (citations and
 * line sources), never typed in. Interpret proposals are suggestions the adult must confirm.
 */
import type { AIResult } from '../api';
import { useT } from '../i18n';
import { StateChip } from './ui';

/** The badge's English source text and its `{n}` variable for one answer. */
export function aiBadgeText(result: AIResult): { text: string; vars: Record<string, string> } {
  if (result.mode === 'abstained') return { text: "We don't have a reliable source for that", vars: {} };
  if (result.mode !== 'model') return { text: 'Checked answer', vars: {} };
  if (result.task === 'profile') return { text: 'AI suggestion — confirm', vars: {} };
  const sources = new Set([...result.citations, ...result.rendered.flatMap((line) => line.source_ids)]);
  if (sources.size === 1) return { text: 'AI-written from one checked source', vars: {} };
  if (sources.size === 0) return { text: 'AI-written · checked', vars: {} };
  return { text: 'AI-written from {n} checked sources', vars: { n: String(sources.size) } };
}

/** The badge chip for one answer, in the chosen language. */
export function AiBadge({ result }: { result: AIResult }) {
  const tr = useT();
  const { text, vars } = aiBadgeText(result);
  const state = result.mode === 'model' ? 'simulated' : result.mode === 'abstained' ? 'unknown' : 'estimated';
  return <StateChip state={state} label={tr(text, vars)} />;
}
