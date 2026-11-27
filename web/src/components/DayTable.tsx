/**
 * DayTable: the chart's data as a real table (lazy-loaded). Values are the server's published
 * readings; a missing hour says "no reading".
 */
import type { SeriesPoint } from '../api';
import { useT } from '../i18n';

/** Hourly readings table with caption and header scopes. */
export default function DayTable({ series, dateLabel }: { series: SeriesPoint[]; dateLabel: string }) {
  const tr = useT();
  return (
    <table className="data-table">
      <caption>{tr('Hourly PM2.5 at the station on {date}, µg/m³ (hourly station reading)', { date: dateLabel })}</caption>
      <thead>
        <tr>
          <th scope="col">{tr('Hour (IST)')}</th>
          <th scope="col">PM2.5, µg/m³</th>
          <th scope="col">{tr('Status')}</th>
        </tr>
      </thead>
      <tbody>
        {series.map((point) => (
          <tr key={point.start}>
            <th scope="row">{point.label}</th>
            <td>{point.value ?? '—'}</td>
            <td>{tr(point.status === 'missing' ? 'no reading' : 'reported')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
