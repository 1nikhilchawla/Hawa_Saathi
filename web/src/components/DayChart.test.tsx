import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { afterEach, describe, expect, it } from 'vitest';
import type { Plan } from '../api';
import fixtures from '../fixtures/server.json';
import DayChart, { chartSummary } from './DayChart';

const plan = fixtures.replay as unknown as Plan;
const markers = plan.markers!;

afterEach(cleanup);

describe('DayChart', () => {
  it('draws 24 hours from the API series: 23 bars and one hatched no-reading gap', () => {
    render(<DayChart series={plan.series} markers={markers} dateLabel="12 Nov 2026" />);
    expect(plan.series).toHaveLength(24);
    const bars = screen.getAllByTestId('bar');
    expect(bars).toHaveLength(23);
    expect(bars.map((b) => b.getAttribute('data-value'))).toEqual(plan.series.filter((p) => p.value !== null).map((p) => p.value));
    const gap = screen.getByTestId('bar-missing');
    expect(gap.querySelector('rect')?.getAttribute('fill')).toMatch(/^url\(#/);
    expect(within(gap).getByText('no reading')).toBeInTheDocument();
  });

  it('places the best-window bracket from markers.best_window and marks the fixed pickup', () => {
    render(<DayChart series={plan.series} markers={markers} dateLabel="12 Nov 2026" />);
    const best = screen.getByTestId('best-bracket');
    expect(best.getAttribute('data-start')).toBe(markers.best_window?.start);
    expect(best.getAttribute('data-end')).toBe(markers.best_window?.end);
    expect(best).toHaveTextContent(`Best ${markers.best_window?.label ?? ''}`);
    expect(screen.getByTestId('usual-bracket')).toHaveTextContent('Usual time 08:00–08:30');
    expect(screen.getByTestId('fixed-marker')).toHaveTextContent('School pickup (fixed) 15:30');
    expect(screen.getByTestId('allowed-span')).toBeInTheDocument();
  });

  it('summarises the data in its accessible name, including the missing hour', () => {
    render(<DayChart series={plan.series} markers={markers} dateLabel="12 Nov 2026" />);
    const img = screen.getByRole('img', { name: /Hourly PM2\.5 on 12 Nov 2026/ });
    expect(img.getAttribute('aria-label')).toContain('one hour missing (11:00–12:00)');
    expect(chartSummary(plan.series, '12 Nov 2026')).toContain('lowest reported hour 12:00–13:00');
  });

  it('shows the same series as a real table, with no serious axe findings', async () => {
    const { container } = render(<DayChart series={plan.series} markers={markers} dateLabel="12 Nov 2026" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(24);
    plan.series.forEach((point, index) => {
      const cells = within(rows[index]!).getAllByRole('cell');
      expect(within(rows[index]!).getByRole('rowheader')).toHaveTextContent(point.label);
      expect(cells[0]).toHaveTextContent(point.value ?? '—');
      expect(cells[1]).toHaveTextContent(point.status === 'missing' ? 'no reading' : 'reported');
    });
    const results = await axe(container);
    expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  });
});
