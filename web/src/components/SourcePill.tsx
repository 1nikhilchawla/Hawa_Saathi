/**
 * SourcePill: a button naming a source by its human-readable publisher; it opens the source
 * drawer and the drawer returns focus to it on close.
 */
import { BookOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Source } from '../api';
import { loadSource, shortName } from '../sources';

/** A pill that loads and shows a source's name. */
export function SourcePill({ id, onOpen }: { id: string; onOpen: (source: Source, opener: HTMLButtonElement) => void }) {
  const [source, setSource] = useState<Source | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    void loadSource(id).then((s) => {
      if (live) setSource(s);
    });
    return () => {
      live = false;
    };
  }, [id]);
  if (source === null) return null;
  return (
    <button ref={ref} type="button" className="pill" onClick={() => ref.current && onOpen(source, ref.current)}>
      <BookOpen size={14} aria-hidden="true" />
      {shortName(source)}
    </button>
  );
}

/** A row of source pills. */
export function SourcePills({ ids, onOpen }: { ids: readonly string[]; onOpen: (source: Source, opener: HTMLButtonElement) => void }) {
  return (
    <div className="pills">
      {[...new Set(ids)].map((id) => (
        <SourcePill key={id} id={id} onOpen={onOpen} />
      ))}
    </div>
  );
}
