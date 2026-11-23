/**
 * DayTable: the chart's data as a real table (lazy-loaded). Values are the server's published
 * readings; a missing hour says "no reading".
 */
import type { SeriesPoint } from '../api';

/** Hourly readings table with caption and header scopes. */
export default function DayTable({ series, dateLabel }: { series: SeriesPoint[]; dateLabel: string }) {
  return (
    <table className="data-table">
      <caption>Hourly PM2.5 at Anand Vihar on {dateLabel}, µg/m³ (hourly station reading)</caption>
      <thead>
        <tr>
          <th scope="col">Hour (IST)</th>
          <th scope="col">PM2.5, µg/m³</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {series.map((point) => (
          <tr key={point.start}>
            <th scope="row">{point.label}</th>
            <td>{point.value ?? '—'}</td>
            <td>{point.status === 'missing' ? 'no reading' : 'reported'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
