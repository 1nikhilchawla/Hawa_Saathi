/**
 * SourceDrawer: a modal side drawer (native <dialog>, which traps focus) with one source's exact
 * provenance: the evidence label, source ID, publisher, year, locator, retrieval date, file hash
 * when one is recorded, and the link. Lazy-loaded.
 */
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { Source } from '../api';
import { useT } from '../i18n';
import { Button } from './ui';

/** The open drawer; `onClose` must return focus to the opener. */
export default function SourceDrawer({
  source,
  evidence,
  onClose,
}: {
  source: Source;
  evidence?: string | undefined;
  onClose: () => void;
}) {
  const tr = useT();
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
        {tr('Close')}
      </Button>
      <h2 id="source-title" lang="en">
        {source.publisher}
      </h2>
      <dl>
        {evidence ? (
          <>
            <dt>{tr('Exact label')}</dt>
            <dd lang="en">{evidence}</dd>
          </>
        ) : null}
        <dt>{tr('Source ID')}</dt>
        <dd>
          <code>{source.id}</code>
        </dd>
        <dt>{tr('Year')}</dt>
        <dd>{source.year}</dd>
        <dt>{tr('Where in the source')}</dt>
        <dd lang="en">{source.locator}</dd>
        <dt>{tr('Retrieved')}</dt>
        <dd>{source.retrieved_on ?? tr('not recorded')}</dd>
        {source.sha256 ? (
          <>
            <dt>{tr('SHA-256 of the downloaded file')}</dt>
            <dd>
              <code className="hash">{source.sha256}</code>
            </dd>
          </>
        ) : null}
        <dt>{tr('Applies to')}</dt>
        <dd lang="en">{source.jurisdiction}</dd>
      </dl>
      {safeUrl ? (
        <a href={safeUrl} target="_blank" rel="noreferrer noopener">
          {tr('Open the source')}
        </a>
      ) : (
        <p className="meta">{tr('This build input has no public link.')}</p>
      )}
      <p className="meta section">
        <a href="#/sources" onClick={onClose}>
          {tr('All sources, hashes and missing hours')}
        </a>
      </p>
    </dialog>
  );
}
