/**
 * Sources & data: every source with publisher, year, locator and link; the archive's provenance
 * (hashes, retrieval date, missing hours, distributor credit); the locality-coordinate record;
 * and a "Check hosted service" panel that reads this server's live response headers and AI
 * status. Lazy-loaded; read-only.
 */
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchSources, type SourceList } from './api';
import { Banner, Button, Card } from './components/ui';
import { EN, Tx, useT } from './i18n';
import { aiStatusText, useStatus } from './status';

const HEADERS: [string, string][] = [
  ['content-security-policy', 'Content-Security-Policy'],
  ['x-content-type-options', 'X-Content-Type-Options'],
  ['referrer-policy', 'Referrer-Policy'],
  ['permissions-policy', 'Permissions-Policy'],
  ['strict-transport-security', 'Strict-Transport-Security'],
];

/** The Sources & data screen. */
export default function Sources() {
  const tr = useT();
  const [list, setList] = useState<SourceList | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetchSources(controller.signal)
      .then(setList)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  return (
    <>
      <div className="page-head">
        <h1>{tr('Sources & data')}</h1>
        <p>{tr('Every number in the app traces back to one of these records. Nothing here is live unless it says so.')}</p>
      </div>
      <HostedCheck />
      {failed ? <Banner tone="error">{tr('The source list could not be loaded. Help still works offline.')}</Banner> : null}
      {list ? (
        <>
          <Card id="archive-h" className="section" title={tr('Recorded station readings')}>
            <dl className="summary section">
              <div>
                <dt>{tr('Monitoring')}</dt>
                <dd lang="en">{list.archive.monitoring_authority}</dd>
              </div>
              <div>
                <dt>{tr('Distributed by')}</dt>
                <dd lang="en">{list.archive.distributor}</dd>
              </div>
              <div>
                <dt>{tr('Credit as downloaded')}</dt>
                <dd lang="en">{list.archive.credit_as_downloaded}</dd>
              </div>
              <div>
                <dt>{tr('Station column')}</dt>
                <dd lang="en">{list.archive.station_column_exact}</dd>
              </div>
              <div>
                <dt>{tr('Date recorded')}</dt>
                <dd>{list.archive.archive_date_local}</dd>
              </div>
              <div>
                <dt>{tr('Retrieved')}</dt>
                <dd>{list.archive.retrieved_on_ist}</dd>
              </div>
              <div>
                <dt>{tr('Hours')}</dt>
                <dd>
                  {tr('{reported} of {slots} reported', { reported: String(list.archive.reported), slots: String(list.archive.slots) })}
                </dd>
              </div>
              <div>
                <dt>{tr('Missing hours (kept as gaps, never filled)')}</dt>
                <dd>{list.archive_missing.join('; ')}</dd>
              </div>
              <div>
                <dt>{tr('Downloaded file SHA-256')}</dt>
                <dd>
                  <code className="hash">{list.archive.raw.sha256}</code> {tr('({n} bytes)', { n: String(list.archive.raw.bytes) })}
                </dd>
              </div>
              <div>
                <dt>{tr('Station extract SHA-256')}</dt>
                <dd>
                  <code className="hash">{list.archive.derived.sha256}</code> {tr('({n} bytes)', { n: String(list.archive.derived.bytes) })}
                </dd>
              </div>
            </dl>
            <p className="meta section">
              <a href={list.archive.source_url} target="_blank" rel="noreferrer noopener">
                {tr('Open the download page')}
              </a>
            </p>
          </Card>
          <Card id="localities-h" className="section" title={tr('Locality coordinates')}>
            <p className="section">
              <Tx
                text="{publisher}, retrieved {date}. Used only to find the nearest station with data and the regional model point."
                parts={{ publisher: <EN>{list.localities.coordinates.publisher}</EN>, date: list.localities.coordinates.retrieved_on }}
              />
            </p>
            <ul className="stack-sm section">
              {Object.entries(list.localities.coordinates.raw).map(([key, raw]) => (
                <li key={key}>
                  <span lang="en">{key}</span>: <code className="hash">{raw.sha256}</code>
                </li>
              ))}
            </ul>
          </Card>
          <section className="section" aria-labelledby="all-h">
            <h2 id="all-h">{tr('All sources')}</h2>
            <div className="table-wrap section">
              <table className="sources-table">
                <thead>
                  <tr>
                    <th scope="col">{tr('Publisher')}</th>
                    <th scope="col">{tr('Year')}</th>
                    <th scope="col">{tr('Where in the source')}</th>
                    <th scope="col">{tr('Link')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.sources.map((source) => (
                    <tr key={source.id}>
                      <th scope="row" lang="en">
                        {source.publisher}
                        <br />
                        <code>{source.id}</code>
                      </th>
                      <td>{source.year}</td>
                      <td lang="en">{source.locator}</td>
                      <td>
                        {source.url.startsWith('https://') ? (
                          <a href={source.url} target="_blank" rel="noreferrer noopener">
                            {tr('Open')}
                          </a>
                        ) : (
                          tr('Build input (no public link)')
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </>
  );
}

/** Reads this server's own response headers and AI status, as served right now. */
function HostedCheck() {
  const tr = useT();
  const status = useStatus();
  const [headers, setHeaders] = useState<Record<string, string | null> | null>(null);
  const [failed, setFailed] = useState(false);

  async function check() {
    setFailed(false);
    try {
      const response = await fetch('/healthz', { cache: 'no-store', credentials: 'same-origin' });
      setHeaders(Object.fromEntries(HEADERS.map(([key]) => [key, response.headers.get(key)])));
    } catch {
      setFailed(true);
    }
  }

  return (
    <Card id="hosted-h" icon={ShieldCheck} title={tr('Check hosted service')}>
      <p className="section">{tr(aiStatusText(status))}.</p>
      <div className="actions">
        <Button variant="secondary" onClick={check}>
          {tr('Check response headers now')}
        </Button>
      </div>
      {failed ? <Banner tone="error">{tr('The server could not be reached.')}</Banner> : null}
      {headers ? (
        <dl className="summary section" aria-live="polite">
          {HEADERS.map(([key, label]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                {headers[key] ? (
                  <code className="hash">{headers[key]}</code>
                ) : key === 'strict-transport-security' ? (
                  tr('Not sent: this connection is plain HTTP. The HTTPS deployment sends it.')
                ) : (
                  tr('Missing')
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Card>
  );
}
