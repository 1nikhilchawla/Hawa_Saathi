/**
 * DayChart: a hand-built SVG of the 24 hourly PM2.5 readings returned by the server
 * (`plan.series`) with the allowed span, usual time, best window and fixed events
 * (`plan.markers`). Bar heights and colours are geometry only; every number and time shown is
 * taken from the series or markers. A missing hour is drawn hatched with "no reading", never as
 * a zero bar. Hourly concentration is not an AQI, so no NAQI colours or labels are used.
 */
import { Suspense, lazy, useEffect, useId, useRef, useState } from 'react';
import type { Markers, SeriesPoint } from '../api';
import type { Lang } from '../copy';
import { translate, useLang } from '../i18n';
import { Button } from './ui';

const DayTable = lazy(() => import('./DayTable'));

const W = 960;
/** Widths at or below this are phones: label every third hour. */
const NARROW = 419;
const MIN_W = 280;
const H = 320;
const TOP = 66;
const BOTTOM = 272;
const RAMP = ['var(--ramp-1)', 'var(--ramp-2)', 'var(--ramp-3)', 'var(--ramp-4)', 'var(--ramp-5)'];

function minutesOfDay(iso: string): number {
  const time = iso.slice(11, 16);
  const [h, m] = time.split(':').map((x) => Number.parseInt(x, 10));
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Lowest reported hour and number of missing hours, as words for the accessible summary. */
export function chartSummary(series: SeriesPoint[], dateLabel: string, lang: Lang = 'en'): string {
  const tr = (text: string, vars?: Record<string, string>) => translate(text, lang, vars);
  const reported = series.filter((p) => p.status === 'reported' && p.value !== null);
  const lowest = reported.reduce<SeriesPoint | null>((best, p) => (best === null || Number(p.value) < Number(best.value) ? p : best), null);
  const missing = series.filter((p) => p.status === 'missing');
  const hours = missing.map((p) => p.label).join(', ');
  const missingText =
    missing.length === 0
      ? tr('no hours missing')
      : tr(missing.length === 1 ? 'one hour missing ({hours})' : 'several hours missing ({hours})', { hours });
  return tr('Hourly PM2.5 on {date}; lowest reported hour {lowest}; {missing}.', {
    date: dateLabel,
    lowest: lowest ? lowest.label : tr('none'),
    missing: missingText,
  });
}

/**
 * Geometry for a container width (U-2): the SVG is drawn at the container's own width, so one
 * viewBox unit is one CSS pixel and 12-unit text stays 12 px on a phone; phones label every
 * third hour, wider screens every second hour.
 */
export function chartLayout(width: number): { width: number; labelEvery: number } {
  return { width: Math.max(Math.round(width), MIN_W), labelEvery: width <= NARROW ? 3 : 2 };
}

/** The 24-hour chart card body. */
export default function DayChart({ series, markers, dateLabel }: { series: SeriesPoint[]; markers: Markers; dateLabel: string }) {
  const lang = useLang();
  const tr = (text: string, vars?: Record<string, string>) => translate(text, lang, vars);
  const [table, setTable] = useState(false);
  const patternId = useId().replace(/:/g, '');
  const scroller = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(W);
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const el = scroller.current;
    if (el === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setMeasured(entry.contentRect.width);
      setScrollable(el.scrollWidth > el.clientWidth + 1);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const layout = chartLayout(measured);
  const width = layout.width;
  const ticks = markers.axis_ticks;
  const top = Number(ticks.at(-1) ?? '1');
  const slot = width / 24;
  const x = (iso: string) => (minutesOfDay(iso) / 1440) * width;
  const y = (value: number) => BOTTOM - (value / top) * (BOTTOM - TOP);
  const band = markers.allowed_span;
  const usual = markers.baseline_window;
  const best = markers.best_window;
  return (
    <div>
      <div className="chart">
        <svg className="chart__axis" viewBox={`0 0 48 ${H}`} aria-hidden="true" focusable="false">
          {ticks.map((tick) => (
            <text key={tick} x="44" y={y(Number(tick)) + 4} textAnchor="end" fontSize="12" fill="var(--ink-2)">
              {tick}
            </text>
          ))}
        </svg>
        <div
          ref={scroller}
          className="chart__scroll"
          tabIndex={0}
          role="region"
          aria-label={tr(scrollable ? 'Hourly PM2.5 chart. Scroll sideways for the rest of the day.' : 'Hourly PM2.5 chart')}
        >
          <svg viewBox={`0 0 ${width} ${H}`} width="100%" role="img" aria-label={chartSummary(series, dateLabel, lang)}>
            <defs>
              <pattern id={patternId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="8" stroke="var(--bar-stroke)" strokeWidth="2" />
              </pattern>
            </defs>
            {band ? (
              <rect
                data-testid="allowed-span"
                x={x(band.start)}
                y={TOP - 10}
                width={x(band.end) - x(band.start)}
                height={BOTTOM - TOP + 10}
                fill="var(--band)"
              />
            ) : null}
            {ticks.map((tick) => (
              <line key={tick} x1="0" x2={width} y1={y(Number(tick))} y2={y(Number(tick))} stroke="var(--line)" strokeWidth="1" />
            ))}
            {series.map((point) => {
              const bw = slot * 0.75;
              const bx = x(point.start) + (slot - bw) / 2;
              if (point.status === 'missing' || point.value === null) {
                return (
                  <g key={point.start} data-testid="bar-missing">
                    <rect
                      x={bx}
                      y={TOP + 40}
                      width={bw}
                      height={BOTTOM - TOP - 40}
                      fill={`url(#${patternId})`}
                      stroke="var(--bar-stroke)"
                      strokeDasharray="4 3"
                    />
                    <text x={bx + bw / 2} y={TOP + 30} textAnchor="middle" fontSize="12" fill="var(--ink)">
                      {tr('no reading')}
                    </text>
                  </g>
                );
              }
              const value = Number(point.value);
              const step = Math.min(RAMP.length - 1, Math.floor((value / top) * RAMP.length));
              return (
                <rect
                  key={point.start}
                  data-testid="bar"
                  data-value={point.value}
                  x={bx}
                  y={y(value)}
                  width={bw}
                  height={BOTTOM - y(value)}
                  rx="3"
                  fill={RAMP[step]}
                  stroke="var(--bar-stroke)"
                  strokeWidth="1"
                />
              );
            })}
            {usual ? (
              <g data-testid="usual-bracket">
                <rect
                  x={x(usual.start)}
                  y={TOP - 34}
                  width={Math.max(x(usual.end) - x(usual.start), 4)}
                  height="8"
                  fill="none"
                  stroke="var(--ink)"
                  strokeWidth="2"
                />
                <text x={x(usual.start)} y={TOP - 38} fontSize="12" fill="var(--ink)">
                  {tr('Usual time {time}', { time: usual.label })}
                </text>
              </g>
            ) : null}
            {best ? (
              <g data-testid="best-bracket" data-start={best.start} data-end={best.end}>
                <rect x={x(best.start)} y={TOP - 18} width={Math.max(x(best.end) - x(best.start), 4)} height="8" fill="var(--primary)" />
                <text x={x(best.start)} y={TOP - 22} fontSize="12" fontWeight="700" fill="var(--primary)">
                  {tr('Best {time}', { time: best.label })}
                </text>
              </g>
            ) : null}
            {markers.fixed_events.map((event) => (
              <g key={event.label_id} data-testid="fixed-marker">
                <line
                  x1={x(event.at)}
                  x2={x(event.at)}
                  y1={TOP - 10}
                  y2={BOTTOM}
                  stroke="var(--ink)"
                  strokeWidth="2"
                  strokeDasharray="5 4"
                />
                <text x={x(event.at) + 4} y={TOP + 2} fontSize="12" fill="var(--ink)">
                  {tr(event.label_id === 'pickup' ? 'School pickup (fixed) {time}' : 'Fixed event {time}', { time: event.label })}
                </text>
              </g>
            ))}
            {series.map((point, index) =>
              index % layout.labelEvery === 0 ? (
                <text
                  key={`l-${point.start}`}
                  x={x(point.start) + slot / 2}
                  y={BOTTOM + 20}
                  textAnchor="middle"
                  fontSize="12"
                  fill="var(--ink-2)"
                >
                  {point.label.slice(0, 5)}
                </text>
              ) : null,
            )}
            <line x1="0" x2={width} y1={BOTTOM} y2={BOTTOM} stroke="var(--line-strong)" strokeWidth="1" />
          </svg>
        </div>
      </div>
      {scrollable ? (
        <p className="meta chart__hint" aria-hidden="true">
          {tr('Scroll sideways for the rest of the day →')}
        </p>
      ) : null}
      <div className="chart-legend">
        <span>{tr('PM2.5, µg/m³ (hourly station reading)')}</span>
        <span>
          <span className="swatch swatch--1" />
          <span className="swatch swatch--3" />
          <span className="swatch swatch--5" />
          {tr('lower → higher')}
        </span>
        <span>
          <span className="swatch swatch--band" />
          {tr('allowed time for the errand')}
        </span>
      </div>
      <div className="actions">
        <Button small variant="secondary" aria-expanded={table} onClick={() => setTable(!table)}>
          {tr(table ? 'Hide table' : 'Show as table')}
        </Button>
      </div>
      {table ? (
        <Suspense fallback={<p role="status">{tr('Loading table…')}</p>}>
          <DayTable series={series} dateLabel={dateLabel} />
        </Suspense>
      ) : null}
    </div>
  );
}
