/**
 * SourcePill: a button naming a source in plain words ("CPCB/DPCC station · 12 Nov 2026",
 * "Example", "Your entry", or the publisher); it opens the source drawer, which shows the exact
 * evidence label, source ID and hash, and returns focus to the pill on close.
 */
import { BookOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Source } from '../api';
import { EN, Tx, useT } from '../i18n';
import { isOwnName, loadSource, plainSourceName } from '../sources';

type Opener = (source: Source, opener: HTMLButtonElement, evidence?: string) => void;

/** A pill that loads and shows a source's plain name. */
export function SourcePill({
  id,
  onOpen,
  evidence,
  recordedOn,
}: {
  id: string;
  onOpen: Opener;
  evidence?: string | undefined;
  recordedOn?: string | undefined;
}) {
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
    <button ref={ref} type="button" className="pill" onClick={() => ref.current && onOpen(source, ref.current, evidence)}>
      <BookOpen size={14} aria-hidden="true" />
      <PillName source={source} recordedOn={recordedOn} />
    </button>
  );
}

/** The plain pill name: our own words are translated; a publisher's name stays English. */
function PillName({ source, recordedOn }: { source: Source; recordedOn?: string | undefined }) {
  const tr = useT();
  const name = plainSourceName(source, recordedOn);
  if (source.id.startsWith('obs.')) {
    return recordedOn ? <Tx text="CPCB/DPCC station · {date}" parts={{ date: <EN>{recordedOn}</EN> }} /> : <>{tr('CPCB/DPCC station')}</>;
  }
  return isOwnName(source.id) ? <>{tr(name)}</> : <EN>{name}</EN>;
}

/** A row of source pills. */
export function SourcePills({ ids, onOpen }: { ids: readonly string[]; onOpen: Opener }) {
  return (
    <div className="pills">
      {[...new Set(ids)].map((id) => (
        <SourcePill key={id} id={id} onOpen={onOpen} />
      ))}
    </div>
  );
}
