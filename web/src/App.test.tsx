import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sourcesDoc from '../../data/sources.json';
import App from './App';
import type { AIResult, Plan, Slot } from './api';
import fixtures from './fixtures/server.json';

const replay = fixtures.replay as unknown as Plan;
const pinned = fixtures.pinned as unknown as Plan;
const explain = fixtures.explain as unknown as AIResult;
const ask = fixtures.ask as unknown as AIResult;
const notice = fixtures.notice as unknown as AIResult;
const sources = new Map(sourcesDoc.sources.map((s) => [s.id, s]));

type Handler = (url: string, init?: RequestInit) => Promise<Response>;
let calls: { url: string; body: unknown }[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function serve(handler?: Handler) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.startsWith('/v1/sources/')) {
        const record = sources.get(decodeURIComponent(url.slice('/v1/sources/'.length)));
        return record ? json(record) : json({ code: 404, message_id: 'error.unknown_source', request_id: 'x' }, 404);
      }
      if (handler) return handler(url, init);
      if (url.startsWith('/v1/plan')) {
        const body = JSON.parse(String(init?.body)) as { profile: { fixed: { id: string }[] } };
        return json(body.profile.fixed.some((e) => e.id === 'errand') ? pinned : replay);
      }
      if (url.startsWith('/v1/conditions'))
        return json({ mode: 'archive', locality: 'anand_vihar', station_state: 'matched', hours: [], warnings: [], sources: [] });
      if (url === '/v1/ai/explain') return json(explain);
      if (url === '/v1/ai/ask') return json(ask);
      if (url === '/v1/ai/notice') return json(notice);
      if (url === '/v1/session/reset') return new Response(null, { status: 204 });
      if (url.startsWith('/v1/replay')) return json(replay);
      return json({ code: 404, message_id: 'error.not_found', request_id: 'x' }, 404);
    }),
  );
}

function go(route: string) {
  window.location.hash = `#/${route}`;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

async function seriousViolations(container: HTMLElement) {
  const results = await axe(container);
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

/** Visible digits left after removing every server slot value, series value and household input. */
function unslottedDigits(text: string, plan: Plan, extra: Slot[] = []): string {
  const allowed = [...plan.slots, ...extra, ...(plan.order?.slots ?? [])].flatMap((s) => [s.display, s.unit, s.period ?? '']);
  allowed.push(...(plan.ranking?.not_compared.map((n) => n.label) ?? []), '15:30', '08:00', 'PM2.5', 'CO₂e', '112');
  for (const point of plan.series) allowed.push(point.label, point.label.slice(0, 5), point.value ?? '');
  const markers = plan.markers;
  if (markers) {
    allowed.push(...markers.axis_ticks, ...markers.fixed_events.map((e) => e.label));
    for (const mark of [markers.baseline_window, markers.best_window, markers.allowed_span]) if (mark) allowed.push(mark.label);
  }
  let rest = text;
  for (const token of allowed.filter((a) => a !== '').sort((a, b) => b.length - a.length)) rest = rest.split(token).join(' ');
  return rest.replace(/[^0-9०-९੦-੯]/g, '');
}

beforeEach(() => {
  window.location.hash = '#/profile';
  serve();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('screens and accessibility (R30 automated part)', () => {
  it('profile has one h1, landmarks, skip link and no serious axe findings', async () => {
    const { container } = render(<App />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByText('Skip to main content')).toHaveAttribute('href', '#main');
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('household steps move focus to the step heading and safety gates Continue', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Language & place' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click((await screen.findAllByRole('radio', { name: 'Not sure' }))[0]!);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });

  it('today renders both receipts from server slots with no serious axe findings', async () => {
    const { container } = render(<App />);
    act(() => go('today'));
    expect(await screen.findByRole('article', { name: 'Air you breathe' })).toBeInTheDocument();
    const air = screen.getByRole('article', { name: 'Air you breathe' });
    expect(within(air).getByText(/25\.5 µg·h\/m³/)).toBeInTheDocument();
    expect(within(air).getByText('study-based scenario', { selector: '.chip' })).toBeInTheDocument();
    expect(screen.getAllByRole('article', { name: 'Pollution you release' }).length).toBeGreaterThan(0);
    expect(screen.getByText(/0\.014–0\.021 g PM2\.5/)).toBeInTheDocument();
    expect(screen.getByText(/^7\.74 g PM2\.5$/)).toBeInTheDocument();
    expect(screen.getByText(/^150 m³\/h$/)).toBeInTheDocument();
    const hero = screen.getByRole('region', { name: 'Your best move today' });
    const errandRelease = within(hero).getByRole('article', { name: 'Pollution you release' });
    expect(errandRelease).toHaveTextContent('Same walk, different time');
    expect(errandRelease).not.toHaveTextContent('vehicle leg');
    const order = screen.getByRole('region', { name: 'Legal order on this date' });
    expect(order).toHaveTextContent('order of 06 Nov 2026');
    expect(order).toHaveTextContent('382 city AQI as stated in the order (Very Poor)');
    expect(order).not.toHaveTextContent('))');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('every visible number on Today comes from a server slot, series or household input (R25 UI scan)', async () => {
    render(<App />);
    act(() => go('today'));
    await screen.findByRole('article', { name: 'Air you breathe' });
    expect(unslottedDigits(screen.getByRole('main').textContent ?? '', replay)).toBe('');
  });

  it('help, ask and RWA screens have no serious axe findings', async () => {
    const { container } = render(<App />);
    for (const route of ['help', 'ask', 'rwa']) {
      act(() => go(route));
      await screen.findAllByRole('heading', { level: 1 });
      expect(await seriousViolations(container)).toEqual([]);
    }
  });
});

describe("I can't change this", () => {
  it('pins the errand, bumps the revision and removes the saving', async () => {
    render(<App />);
    act(() => go('today'));
    await screen.findByRole('article', { name: 'Air you breathe' });
    const hero = screen.getByRole('region', { name: 'Your best move today' });
    fireEvent.click(within(hero).getByRole('button', { name: "I can't change this" }));
    await waitFor(() => expect(screen.getByText(/No change claimed/)).toBeInTheDocument());
    expect(screen.getByText('Kept as is — saving removed')).toBeInTheDocument();
    const posted = calls.filter((c) => c.url === '/v1/plan').at(-1)?.body as { profile: { revision: number; fixed: { id: string }[] } };
    expect(posted.profile.revision).toBe(1);
    expect(posted.profile.fixed.map((e) => e.id)).toEqual(['pickup', 'errand']);
    expect(screen.queryByText(/25\.5/)).not.toBeInTheDocument();
  });
});

describe('S02 / R17 emergency', () => {
  it('a burning angithi jumps to an assertive, focused 112 alert and clears cards', async () => {
    render(<App />);
    fireEvent.click(screen.getByLabelText('Angithi / charcoal'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(within(alert).getByText(/Move everyone into fresh air now/)).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');
    expect(calls.some((c) => c.url.startsWith('/v1/ai'))).toBe(false);
    act(() => go('today'));
    expect(await screen.findByText(/Planning is paused for safety/)).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it('help works offline with no network at all', async () => {
    serve(() => Promise.reject(new TypeError('offline')));
    render(<App />);
    act(() => go('help'));
    expect(await screen.findByText(/Move everyone into fresh air now/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');
    expect(screen.getByText(/Clinical and language review pending/)).toBeInTheDocument();
  });
});

describe('R29 declined AI and reset', () => {
  it('without consent the plan and a template explanation still work', async () => {
    render(<App />);
    act(() => go('today'));
    await screen.findByRole('article', { name: 'Air you breathe' });
    fireEvent.click(screen.getByRole('button', { name: 'Explain this plan' }));
    expect(await screen.findByText(/Standard template \(no_consent\)/)).toBeInTheDocument();
    const sent = calls.find((c) => c.url === '/v1/ai/explain')?.body as { consent: { allow_remote: boolean } };
    expect(sent.consent.allow_remote).toBe(false);
  });

  it('reset clears state and a late plan response is dropped', async () => {
    let release: (r: Response) => void = () => undefined;
    serve((url) => {
      if (url === '/v1/plan') return new Promise<Response>((resolve) => (release = resolve));
      if (url === '/v1/session/reset') return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(json({ mode: 'archive', hours: [], warnings: [], sources: [] }));
    });
    render(<App />);
    act(() => go('today'));
    await waitFor(() => expect(calls.some((c) => c.url === '/v1/plan')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Reset and clear my data' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/v1/session/reset')).toBe(true));
    await act(async () => release(json(replay)));
    expect(screen.queryByText(/25\.5/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My household' })).toBeInTheDocument();
  });
});

describe('A09 RWA notice', () => {
  it('previews public facts as React text, sends no household data and copies on request', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const injected: AIResult = {
      ...notice,
      rendered: [...notice.rendered, { text: '<b>bold</b>', lang: 'en', slot_ids: [], source_ids: [] }],
    };
    serve(async (url) => (url === '/v1/ai/notice' ? json(injected) : json(replay)));
    const { container } = render(<App />);
    act(() => go('rwa'));
    fireEvent.click(await screen.findByRole('button', { name: 'Draft preview' }));
    expect(await screen.findByText(/Historical replay: this notice describes a past day/)).toBeInTheDocument();
    expect(screen.getByText(/188 µg\/m³/)).toBeInTheDocument();
    expect(screen.getByText('<b>bold</b>')).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('No household details are included.')).toBeInTheDocument();
    const body = calls.find((c) => c.url === '/v1/ai/notice')?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['as_of', 'consent', 'language', 'locality', 'safety', 'ventilation']);
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy notice' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Copied. Nothing was sent.')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith('/v1/ai/')).length).toBe(1);
  });
});

describe('Ask and sources', () => {
  it('shows a grounded answer with human-named source pills; the drawer returns focus to its pill', async () => {
    render(<App />);
    act(() => go('ask'));
    fireEvent.click(await screen.findByRole('button', { name: 'Paudhe se dhuaan saaf?' }));
    expect(await screen.findByText(/houseplants clean room air far too slowly/)).toBeInTheDocument();
    const pill = await screen.findByRole('button', { name: 'Cummings & Waring' });
    expect(screen.queryByText(/plants\.review/)).not.toBeInTheDocument();
    fireEvent.click(pill);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cummings & Waring' })).toBeInTheDocument();
    expect(within(dialog).getByText('J Expo Sci Environ Epidemiol 2020; abstract')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(pill).toHaveFocus());
  });
});
