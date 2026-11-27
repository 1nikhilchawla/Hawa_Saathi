/**
 * Interface language. English is the source text and the dictionary key; Hindi strings live in
 * `hi.ts` (drafts pending native review). Text that must stay English (station names, source
 * publishers, server-written order text, "PM2.5") is wrapped in `<EN>` so it carries lang="en"
 * and screen readers switch voice (WCAG 3.1.2).
 */
import { Fragment, createContext, useContext, type ReactNode } from 'react';
import type { Lang } from './copy';

/** The Hindi dictionary, fetched the first time Hindi is chosen so English visitors never load it. */
let HI: Record<string, string> | null = null;

/**
 * Resolve once `lang` can be shown. Hindi waits for its dictionary (precached by the service
 * worker for offline use); if it still cannot load, the English text stays and nothing throws.
 */
export async function prepareLanguage(lang: Lang): Promise<void> {
  if (lang !== 'hi' || HI !== null) return;
  try {
    HI = (await import('./hi')).HI;
  } catch {
    // Offline before the dictionary was cached: English text stays readable.
  }
}

/** The language the household chose; Punjabi falls back to English text. */
export const LangContext = createContext<Lang>('en');

/** Translate English source text, then fill `{name}` variables. */
export function translate(text: string, lang: Lang, vars: Record<string, string> = {}): string {
  let out = lang === 'hi' ? (HI?.[text] ?? text) : text;
  for (const [key, value] of Object.entries(vars)) out = out.split(`{${key}}`).join(value);
  return out;
}

/** Whether the loaded Hindi dictionary has this English source text. */
export function hasTranslation(text: string): boolean {
  return HI !== null && text in HI;
}

/** The current language. */
export function useLang(): Lang {
  return useContext(LangContext);
}

/** A translator bound to the current language. */
export function useT(): (text: string, vars?: Record<string, string>) => string {
  const lang = useLang();
  return (text, vars) => translate(text, lang, vars);
}

/** Text that stays English inside a Hindi page, marked so assistive technology reads it as English. */
export function EN({ children }: { children: ReactNode }) {
  return <span lang="en">{children}</span>;
}

/**
 * A translated sentence with elements in it: `{name}` placeholders are replaced by the nodes in
 * `parts`, so word order follows the language rather than the English JSX.
 */
export function Tx({ text, parts }: { text: string; parts: Record<string, ReactNode> }) {
  const lang = useLang();
  const pieces = translate(text, lang).split(/(\{[a-z_]+\})/);
  return (
    <>
      {pieces.map((piece, index) => {
        const name = /^\{([a-z_]+)\}$/.exec(piece)?.[1];
        return <Fragment key={index}>{name !== undefined && name in parts ? parts[name] : piece}</Fragment>;
      })}
    </>
  );
}
