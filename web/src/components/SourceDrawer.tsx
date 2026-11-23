/**
 * SourceDrawer: a modal side drawer (native <dialog>, which traps focus) showing one source's
 * publisher, year, locator, link and retrieval date. Lazy-loaded.
 */
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { Source } from '../api';
import { Button } from './ui';

/** The open drawer; `onClose` must return focus to the opener. */
export default function SourceDrawer({ source, onClose }: { source: Source; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    try {
      dialog.showModal();
    } catch {
      // Environments without modal dialogs (tests) still show the drawer.
      dialog.setAttribute('open', '');
    }
    dialog.querySelector<HTMLElement>('button')?.focus();
  }, []);
  const safeUrl = source.url.startsWith('https://') ? source.url : null;
  return (
    <dialog ref={ref} className="drawer" aria-labelledby="source-title" onClose={onClose} onCancel={onClose}>
      <Button small variant="tertiary" icon={X} onClick={onClose}>
        Close
      </Button>
      <h2 id="source-title">{source.publisher}</h2>
      <dl>
        <dt>Year</dt>
        <dd>{source.year}</dd>
        <dt>Where in the source</dt>
        <dd>{source.locator}</dd>
        <dt>Retrieved</dt>
        <dd>{source.retrieved_on ?? 'not recorded'}</dd>
        <dt>Applies to</dt>
        <dd>{source.jurisdiction}</dd>
      </dl>
      {safeUrl ? (
        <a href={safeUrl} target="_blank" rel="noreferrer noopener">
          Open the source
        </a>
      ) : (
        <p className="meta">This build input has no public link.</p>
      )}
    </dialog>
  );
}
