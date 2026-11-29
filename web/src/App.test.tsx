import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import provenance from '../../data/provenance.json';
import sourcesDoc from '../../data/sources.json';
import stations from '../../data/stations.json';
import App from './App';
import type { AIResult, Conditions, Plan, PlanRequest, Slot } from './api';
import fixtures from './fixtures/server.json';
import { initialState, reducer } from './state';

const replay = fixtures.replay as unknown as Plan;
const pinned = fixtures.pinned as unknown as Plan;
const explain = fixtures.explain as unknown as AIResult;
const ask = fixtures.ask as unknown as AIResult;
const notice = fixtures.notice as unknown as AIResult;
const sources = new Map(sourcesDoc.sources.map((s) => [s.id, s]));

/** Server-shaped slots for the conditions blocks (values copied from the archive series). */
const morning = replay.series.find((p) => p.label.startsWith('08:00'))!;
const heroSlot: Slot = {
  ...replay.slots[0]!,
  id: 'hero.pm',
  value: morning.value!,
  display: morning.value!,
  unit: 'µg/m³',
  format: 'count',
  source_id: 'obs.av.nov',
  evidence_kind: 'archived observation',
  period: '08:00–09:00 IST, 12 Nov 2026',
  direction: 'none',
};
const regionalSlot: Slot = {
  ...heroSlot,
  id: 'regional.pm',
  value: '150.4',
  display: '150.4',
  source_id: 'cams.model',
  evidence_kind: 'forecast',
  period: '12:00–13:00 IST, 26 Nov 2026',
};
const CONDITIONS: Conditions = {
  mode: 'archive',
  locality: 'anand_vihar',
  greeting: 'morning',
  station_state: 'matched',
  station: 'Anand Vihar, Delhi - DPCC',
  station_distance: null,
  live_feed: false,
  hours: [],
  hero: { status: 'recorded', recorded_on: '12 Nov 2026', hour: '08:00–09:00', age: null, slot: heroSlot },
  regional: {
    state: 'available',
    reason: null,
    label: 'regional model (CAMS global, ~45 km)',
    attribution: 'Open-Meteo Air Quality API; CAMS',
    source_id: 'cams.model',
    evidence_kind: 'forecast',
    rank_eligible: false,
    rank_reason: 'archive_mode',
    current: regionalSlot,
    hours: [regionalSlot],
  },
  warnings: [],
  sources: [],
};
const SOURCE_LIST = {
  sources: sourcesDoc.sources,
  archive: provenance,
  archive_missing: ['11:00–12:00 IST, 12 Nov 2026'],
  localities: { items: stations.localities, coordinates: stations.locality_coordinates },
};

type Handler = (url: string, init?: RequestInit) => Promise<Response>;
const STATUS_OFF = { providerEnabled: false, provider: 'anthropic', model: 'm', mode: 'template', liveStation: false, lastProvider: null };
let statusBody: Record<string, unknown> = STATUS_OFF;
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
      if (url === '/v1/status') return json(statusBody);
      if (handler) return handler(url, init);
      if (url.startsWith('/v1/plan')) {
        const body = JSON.parse(String(init?.body)) as PlanRequest;
        return json(body.profile.fixed.some((e) => e.id === 'errand') ? pinned : replay);
      }
      if (url.startsWith('/v1/conditions')) return json(CONDITIONS);
      if (url === '/v1/sources') return json(SOURCE_LIST);
      if (url === '/healthz')
        return new Response('{"status":"ok"}', {
          headers: {
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'content-security-policy': "default-src 'self'",
          },
        });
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

function lastPlanRequest(): PlanRequest {
  return calls.filter((c) => c.url === '/v1/plan').at(-1)?.body as PlanRequest;
}

/** Visible words: page text minus exact source IDs (kept one tap away as code) and collapsed details. */
function visibleWords(): string {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('code, details:not([open]) > :not(summary)').forEach((el) => el.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) words.push(node.textContent ?? '');
  return words.join(' ');
}

/** Load the example household from the first screen and open Today. */
async function exampleToday() {
  fireEvent.click(screen.getByRole('button', { name: 'Try an example household' }));
  act(() => go('today'));
  await screen.findByRole('article', { name: 'Air you breathe' });
}

/** Fill step 1 (locality) and move to the safety step. */
function toSafetyStep(locality = 'anand_vihar') {
  fireEvent.change(screen.getByLabelText('Locality'), { target: { value: locality } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

beforeEach(() => {
  window.location.hash = '#/profile';
  statusBody = STATUS_OFF;
  serve();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['explain', explain],
  ['notice', notice],
] as const)('applies only current %s responses after plan changes and resets', (type, result) => {
  const state = initialState();
  const stale = { type, result, generation: state.generation };
  for (const current of [reducer(state, { type: 'constraint', after: '14:00' }), reducer(state, { type: 'reset' })]) {
    expect(reducer(current, stale)).toBe(current);
    const fresh = { ...stale, generation: current.generation };
    expect(reducer(current, fresh)[type]).toBe(result);
  }
});

describe('onboarding first (2.1)', () => {
  it('a first visit opens a blank step 1 with nothing selected and the example option', async () => {
    const { container } = render(<App />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByText('Skip to main content')).toHaveAttribute('href', '#main');
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Where is your household?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Locality')).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Karkarduma, Delhi' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Dwarka Sector 21, Delhi' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Try an example household' })).toBeInTheDocument();
    expect(screen.getByText('Your details stay in this tab.')).toBeInTheDocument();
    expect(screen.getAllByText('No household yet').length).toBeGreaterThan(0);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('Today without a household shows the call-to-action and builds no plan', async () => {
    render(<App />);
    act(() => go('today'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Set up your household first' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try an example household' })).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(calls.some((c) => c.url === '/v1/plan')).toBe(false);
  });

  it('the example household is labelled, and "Enter my details" clears every preset', async () => {
    render(<App />);
    await exampleToday();
    expect(screen.getByText(/Example household — replace with yours/)).toBeInTheDocument();
    expect(screen.getAllByText('Example household · Anand Vihar, Delhi').length).toBeGreaterThan(0);
    expect(lastPlanRequest().inputs.origin).toBe('example');
    fireEvent.click(screen.getByRole('button', { name: 'Enter my details' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Where is your household?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Locality')).toHaveValue('');
    expect(screen.queryByText(/Example household — replace with yours/)).not.toBeInTheDocument();
    expect(screen.getAllByText('No household yet').length).toBeGreaterThan(0);
  });

  it("a family's own household carries only their entries, labelled user-reported", async () => {
    render(<App />);
    toSafetyStep('karkarduma');
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(screen.getByLabelText('Usual start'), { target: { value: '09:00' } });
    fireEvent.change(screen.getAllByLabelText('How long (minutes)')[0]!, { target: { value: '45' } });
    fireEvent.change(screen.getByLabelText('It can move between'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('and'), { target: { value: '17:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build my plan' }));
    await screen.findByRole('article', { name: 'Air you breathe' });
    const sent = lastPlanRequest();
    expect(sent.inputs.origin).toBe('user');
    expect(sent.profile.locality).toBe('karkarduma');
    expect(sent.inputs.event_windows).toEqual([{ event: 'errand', start: '09:00', duration_min: 45 }]);
    expect(sent.inputs.allowed_span).toEqual({ event: 'errand', start: '09:00', end: '17:00' });
    expect(sent.inputs.trip).toBeNull();
    expect(sent.inputs.meal).toBeNull();
    expect(sent.inputs.room).toBeNull();
    expect(sent.profile.fixed).toEqual([]);
    expect(sent.context.scenario_version).not.toMatch(/demo/);
    expect(screen.getAllByText('Your household · Karkarduma, Delhi').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Example household — replace with yours/)).not.toBeInTheDocument();
  });

  it('F7: "Nothing is burning indoors" hides the ventilation question and still lets the family continue', () => {
    render(<App />);
    toSafetyStep();
    expect(screen.getByRole('group', { name: 'Is that room closed right now?' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    expect(screen.queryByRole('group', { name: 'Is that room closed right now?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('F6: times found in "Describe your day" are only suggestions until the family picks one', async () => {
    render(<App />);
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(screen.getByLabelText('What is fixed and what can move?'), {
      target: { value: 'Pickup 15:30 fixed, sabzi subah 8 baje' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Interpret' }));
    expect(await screen.findByText(/Times found: 15:30, 08:00/)).toBeInTheDocument();
    expect(await screen.findByText(/Add the times on the next step/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByLabelText('Usual start')).toHaveValue('');
    expect(screen.getAllByLabelText('Starts at')[0]).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Use 08:00 as the errand start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use 15:30 for the pickup' }));
    expect(screen.getByLabelText('Usual start')).toHaveValue('08:00');
    expect(screen.getAllByLabelText('Starts at')[0]).toHaveValue('15:30');
  });

  it('ALIGN-04 G-4: with AI on, Interpret fills step 4 with suggestions labelled "AI suggestion — confirm"', async () => {
    serve(async (url) =>
      url === '/v1/ai/profile'
        ? json({
            task: 'profile',
            mode: 'model',
            reason: null,
            candidate_ids: [],
            rendered: [],
            citations: [],
            request_id: 'x',
            proposal: { language: 'hinglish', fixed: ['pickup'], flexible: ['errand'], fuel: 'lpg', room: 'single', budget: 'zero' },
            slots: [],
          })
        : json(CONDITIONS),
    );
    render(<App />);
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(screen.getByLabelText('What is fixed and what can move?'), {
      target: { value: 'Pickup fixed, sabzi shift ho sakti' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Interpret' }));
    expect(await screen.findByText('AI suggestion — confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const card = screen.getByRole('status', { name: 'AI suggestion — confirm' });
    expect(within(card).getByText('pickup')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Confirm these answers' })).toBeInTheDocument();
  });

  it('the word "Demo" never renders on any screen (source IDs stay as exact provenance in the drawer)', async () => {
    render(<App />);
    expect(visibleWords()).not.toMatch(/\bdemo\b/i);
    await exampleToday();
    for (const route of ['today', 'profile', 'ask', 'rwa', 'help', 'sources']) {
      act(() => go(route));
      await screen.findAllByRole('heading', { level: 1 });
      expect(visibleWords()).not.toMatch(/\bdemo\b/i);
    }
  });
});

describe('safety answers (1, 2.5)', () => {
  it('no safety answer is pre-selected, every radio has a real value, and Continue waits for both answers', async () => {
    render(<App />);
    toSafetyStep();
    const radios = await screen.findAllByRole('radio');
    expect(radios.length).toBeGreaterThan(0);
    for (const radio of radios) {
      expect(radio).not.toBeChecked();
      expect(radio.getAttribute('value')).not.toBe('on');
      expect(radio.getAttribute('value')).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    // F7: nothing burning needs no ventilation answer, so that question disappears.
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    expect(screen.queryByRole('group', { name: 'Is that room closed right now?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    // A cooking fire indoors brings it back, unanswered, and Continue waits for it.
    fireEvent.click(screen.getByLabelText('Chulha / wood or dung'));
    const ventilation = screen.getByRole('group', { name: 'Is that room closed right now?' });
    for (const radio of within(ventilation).getAllByRole('radio')) expect(radio).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Air can move (door or window open)'));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('household steps move focus to the step heading', async () => {
    render(<App />);
    toSafetyStep();
    const heading = await screen.findByRole('heading', { level: 2, name: 'Safety right now' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Where is your household?' })).toBeInTheDocument();
  });

  it('S02 / R17: a burning angithi jumps to an assertive alert with its heading focused', async () => {
    render(<App />);
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Angithi / charcoal'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    const heading = within(alert).getByRole('heading', { level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveTextContent('Move everyone into fresh air now.');
    expect(alert).toHaveTextContent('Routine suggestions are paused.');
    expect(within(alert).getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');
    expect(within(alert).getByRole('link', { name: /Call 112/ })).toHaveClass('call');
    expect(calls.some((c) => c.url.startsWith('/v1/ai'))).toBe(false);
  });

  it('leaving safety help needs an explicit Yes; Not sure is the default and keeps help on screen', async () => {
    render(<App />);
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Angithi / charcoal'));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Leave safety help' }));
    const question = screen.getByRole('group', { name: 'Is the fire out and is everyone safe outside?' });
    expect(within(question).getByLabelText(/Not sure/)).toBeChecked();
    expect(within(question).getByLabelText('Yes')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const alert = screen.getByRole('alert');
    await waitFor(() => expect(within(alert).getByRole('heading', { level: 2 })).toHaveFocus());
    expect(within(alert).getByRole('link', { name: /Call 112/ })).toHaveClass('call');
    fireEvent.click(screen.getByRole('button', { name: 'Leave safety help' }));
    fireEvent.click(screen.getByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'My household' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('changing the household answer away from a hazard asks first and never unlocks silently', async () => {
    render(<App />);
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Air can move (door or window open)'));
    fireEvent.click(screen.getByLabelText('Angithi / charcoal'));
    await screen.findByRole('alert');
    act(() => go('profile'));
    toSafetyStep();
    fireEvent.click(await screen.findByLabelText('Nothing is burning indoors'));
    expect(screen.getByRole('group', { name: 'Is the fire out and is everyone safe outside?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nothing is burning indoors')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    act(() => go('profile'));
    toSafetyStep();
    fireEvent.click(await screen.findByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByLabelText('Nothing is burning indoors')).toBeChecked());
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('S01: a hazard typed into Ask, a pasted notice or "Describe your day" goes to Help with no AI call', async () => {
    render(<App />);
    for (const text of ['कमरे में अभी अंगीठी जल रही है', 'kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai']) {
      act(() => go('ask'));
      fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Move everyone into fresh air now.');
    }
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Do plants clean smoke?' } });
    fireEvent.change(screen.getByLabelText(/Pasted notice/), {
      target: { value: 'kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    act(() => go('profile'));
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.change(screen.getByLabelText('What is fixed and what can move?'), { target: { value: 'कमरे में अभी अंगीठी जल रही है' } });
    fireEvent.click(screen.getByRole('button', { name: 'Interpret' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('/v1/ai'))).toBe(false);
  });

  it('S08_wizard_cannot_clear_emergency: safe household answers never end an alert raised in Ask', async () => {
    render(<App />);
    await exampleToday();
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'ghar mein aag lagi hai, saans nahi aa rahi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Get everyone out of the building now.');
    fireEvent.click(screen.getByRole('button', { name: 'Leave safety help' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    act(() => go('profile'));
    fireEvent.click(await screen.findByRole('button', { name: 'Enter my details' }));
    expect(screen.getByText(/Safety help is active/)).toBeInTheDocument();
    toSafetyStep();
    fireEvent.click(screen.getByLabelText('Nothing is burning indoors'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Build my plan' }));
    expect(await screen.findByText('Planning is paused for safety.')).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    act(() => go('help'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Get everyone out of the building now.');
    expect(calls.some((c) => c.url.startsWith('/v1/ai'))).toBe(false);
  });

  it('S09 client: a refused or failed answer still shows the emergency number and Get help', async () => {
    serve(async (url) =>
      url === '/v1/ai/ask' ? json({ code: 429, message_id: 'error.rate_limited', request_id: 'x' }, 429) : json(CONDITIONS),
    );
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Do plants clean smoke?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/The answer could not be fetched/)).toBeInTheDocument();
    const line = screen.getByText(/If anyone has chest pain, severe breathlessness, blue lips or has fainted, call/);
    expect(within(line).getByRole('link', { name: '112' })).toHaveAttribute('href', 'tel:112');
    expect(within(line).getByRole('link', { name: 'Get help' })).toHaveAttribute('href', '#/help');
  });

  it('every abstained answer carries the emergency number and Get help', async () => {
    serve(async (url) =>
      url === '/v1/ai/ask'
        ? json({
            ...ask,
            mode: 'abstained',
            reason: 'no_source',
            rendered: [{ text: 'Our sources do not answer that.', lang: 'en', slot_ids: [], source_ids: [] }],
            citations: [],
          })
        : json(CONDITIONS),
    );
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Will it rain?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Our sources do not answer that.')).toBeInTheDocument();
    const line = screen.getByText(/If anyone has chest pain, severe breathlessness, blue lips or has fainted, call/);
    expect(within(line).getByRole('link', { name: '112' })).toHaveAttribute('href', 'tel:112');
    expect(within(line).getByRole('link', { name: 'Get help' })).toHaveAttribute('href', '#/help');
  });

  it('SEC-03: an abstained answer that already ends with the server 112 line shows it once, plus Get help', async () => {
    const net = 'If anyone has chest pain, severe breathlessness, blue lips or has fainted, call 112 now.';
    serve(async (url) =>
      url === '/v1/ai/ask'
        ? json({
            ...ask,
            mode: 'abstained',
            reason: 'no_relevant_passage',
            rendered: [
              { text: 'Our sources do not answer that.', lang: 'en', slot_ids: [], source_ids: [] },
              { text: net, lang: 'en', slot_ids: ['help.number'], source_ids: ['help.india'] },
            ],
            citations: [],
          })
        : json(CONDITIONS),
    );
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Will it rain?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(net)).toBeInTheDocument();
    expect(screen.getAllByText(/If anyone has chest pain, severe breathlessness, blue lips or has fainted, call/)).toHaveLength(1);
    expect(screen.getByText('Get help', { selector: '.safety-line a' })).toHaveAttribute('href', '#/help');
  });

  it('SEC-03: a clarify question on Help ends with the 112 line', async () => {
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'ulti aa rahi hai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const card = await screen.findByRole('region', { name: 'One safety question first' });
    expect(within(card).getByText(/anyone else in the home unwell/)).toBeInTheDocument();
    const line = within(card).getByText(/If anyone has chest pain, severe breathlessness, blue lips or has fainted, call/);
    expect(within(line).getByRole('link', { name: '112' })).toHaveAttribute('href', 'tel:112');
  });

  it.each([
    ['fire', 'flat mein aag lag gayi, dhuaan hi dhuaan', 'Get everyone out of the building now.'],
    ['gas_leak', 'cylinder se gas nikal rahi hai', 'Do not switch any light, fan or appliance on or off'],
    ['co', 'angithi jalake soye the, ab sab ko chakkar aur ulti', 'Move everyone into fresh air now.'],
    ['unconscious', 'dada ji behosh ho gaye', 'if someone cannot be woken up'],
    ['severe', 'sans lene mein bahut takleef', 'Tell the responder about the chest pain'],
    ['child_fast', 'bachcha tezi se saans le raha hai', 'Get urgent medical assessment now.'],
  ])('SEC-01 UI: a %s phrase typed into Ask opens Help with that help copy', async (_kind, text, copy) => {
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(copy);
    expect(window.location.hash).toBe('#/help');
    expect(calls.some((c) => c.url.startsWith('/v1/ai'))).toBe(false);
  });

  it('U-4: Help shows one language by default and a keyboard toggle reveals the other with its own lang', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => go('help'));
    expect(
      await screen.findByText(
        'Move everyone into fresh air now. Call 112 from outside. Stay out until emergency responders say it is safe to return.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/सभी लोग तुरंत बाहर खुली हवा में जाएँ/)).toBeNull();
    const toggle = screen.getByRole('button', { name: 'हिंदी में पढ़ें' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByText(/सभी लोग तुरंत बाहर खुली हवा में जाएँ/)[0]).toHaveAttribute('lang', 'hi');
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

describe('Today with the example household (2.2–2.4)', () => {
  it('renders both receipts with one plain state chip and one source pill each, and no serious axe findings', async () => {
    const { container } = render(<App />);
    await exampleToday();
    const air = screen.getByRole('article', { name: 'Air you breathe' });
    expect(within(air).getByText(/25\.5 µg·h\/m³/)).toBeInTheDocument();
    expect(within(air).getAllByText('Estimate', { selector: '.chip' })).toHaveLength(1);
    expect(within(air).queryByText('study-based scenario', { selector: '.chip' })).not.toBeInTheDocument();
    expect(await within(air).findByRole('button', { name: 'CPCB/DPCC station · 12 Nov 2026' })).toBeInTheDocument();
    const hero = screen.getByRole('region', { name: 'Your best move today' });
    const errandRelease = within(hero).getByRole('article', { name: 'Pollution you release' });
    expect(errandRelease).toHaveTextContent('Same walk, different time');
    expect(within(errandRelease).getByText('No change', { selector: '.chip' })).toBeInTheDocument();
    expect(await within(errandRelease).findByRole('button', { name: 'Example' })).toBeInTheDocument();
    expect(screen.getByText(/0\.014–0\.021 g PM2\.5/)).toBeInTheDocument();
    expect(screen.getByText(/^7\.74 g PM2\.5$/)).toBeInTheDocument();
    expect(screen.getByText(/^150 m³\/h$/)).toBeInTheDocument();
    const order = screen.getByRole('region', { name: 'Legal order on this date' });
    expect(order).toHaveTextContent('order of 06 Nov 2026');
    expect(order).toHaveTextContent('382 city AQI as stated in the order (Very Poor)');
    // ALIGN-01: the 30 Oct direction (5–20 Nov) retained by the 17 Nov order, with its source.
    expect(order).toHaveTextContent(
      'The direction of 30 Oct 2026 also stays in force for 5–20 Nov: dust-raising demolition and outdoor construction are restricted across NCR, except exempted projects, and government and private offices in Delhi and nearby districts work with up to half their staff in person.',
    );
    expect(await within(order).findByRole('button', { name: /Commission for Air Quality Management/ })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('A-2: in latest mode the order strip says which order is the newest one held', async () => {
    serve(async (url, init) => {
      if (url.startsWith('/v1/plan')) {
        const body = JSON.parse(String(init?.body)) as PlanRequest;
        const plan = body.profile.fixed.some((e) => e.id === 'errand') ? pinned : replay;
        return json({ ...plan, context: { ...plan.context, mode: 'latest' } });
      }
      return json(CONDITIONS);
    });
    render(<App />);
    await exampleToday();
    const order = screen.getByRole('region', { name: 'Legal order on this date' });
    expect(order).toHaveTextContent('Latest order we hold: 17 Nov 2026 — check CAQM for newer orders.');
  });

  it('A-2: the recorded day does not show the latest-order note', async () => {
    render(<App />);
    await exampleToday();
    const order = screen.getByRole('region', { name: 'Legal order on this date' });
    expect(order).not.toHaveTextContent('Latest order we hold');
  });

  it('U-1: the answer is the hero — "Your best move today" comes before the station reading and the chart', async () => {
    render(<App />);
    await exampleToday();
    const hero = screen.getByRole('region', { name: 'Your best move today' });
    const station = screen.getByRole('region', { name: 'PM2.5 at the station' });
    const order = screen.getByRole('region', { name: 'Legal order on this date' });
    expect(hero.compareDocumentPosition(station) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(hero.compareDocumentPosition(order) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(hero).getByRole('article', { name: 'Air you breathe' })).toBeInTheDocument();
    expect(within(hero).getByRole('article', { name: 'Pollution you release' })).toBeInTheDocument();
  });

  it('U-6: the station hero says which recorded hour it shows, with a tip explaining the replay', async () => {
    render(<App />);
    await exampleToday();
    const station = screen.getByRole('region', { name: 'PM2.5 at the station' });
    expect(station).toHaveTextContent('Latest hour at this time of day on 12 Nov 2026 (08:00–09:00)');
    const tip = within(station).getByText('How this replay works');
    fireEvent.click(tip);
    expect(within(station).getByText(/recorded on a past day/)).toBeVisible();
  });

  it('greets without a name and leads with the station hero and an honest status line', async () => {
    render(<App />);
    await exampleToday();
    expect(await screen.findByRole('heading', { level: 1, name: 'Good morning' })).toBeInTheDocument();
    expect(screen.getByText("Your household's air and routine in Anand Vihar, Delhi")).toBeInTheDocument();
    const station = screen.getByRole('region', { name: 'PM2.5 at the station' });
    expect(station).toHaveTextContent('Anand Vihar · DPCC');
    expect(station).toHaveTextContent(`${morning.value!} µg/m³`);
    expect(station).toHaveTextContent('08:00–09:00 IST, 12 Nov 2026');
    expect(station).toHaveTextContent('Showing recorded readings from 12 Nov 2026 · live station feed not connected');
    expect(screen.getAllByText('Recorded on 12 Nov 2026').length).toBeGreaterThan(0);
    expect(visibleWords()).not.toMatch(/Historical replay|Archived observation|simulated|study-based scenario|Known zero/);
  });

  it('shows the regional model as its own card that is not a station reading and does not rank', async () => {
    render(<App />);
    await exampleToday();
    const card = await screen.findByRole('region', { name: 'Regional model (CAMS) · not a station reading' });
    expect(card).toHaveTextContent('150.4 µg/m³');
    expect(card).toHaveTextContent('valid 12:00–13:00 IST, 26 Nov 2026');
    expect(card).toHaveTextContent('Not used to rank times');
    expect(within(card).getByText('Model estimate')).toBeInTheDocument();
  });

  it('a distant locality says there is no station data instead of showing another place', async () => {
    serve(async (url) =>
      url.startsWith('/v1/conditions')
        ? json({
            ...CONDITIONS,
            station_state: 'distant',
            hero: null,
            station_distance: { ...heroSlot, id: 'station.distance', value: '26.2', display: '26.2', unit: 'km', period: null },
          })
        : json(replay),
    );
    render(<App />);
    await exampleToday();
    expect(await screen.findByRole('heading', { level: 2, name: 'No station data for this locality yet' })).toBeInTheDocument();
    expect(screen.getByText(/26\.2 km/)).toBeInTheDocument();
  });

  it('every visible number on Today comes from a server slot, series or household input (R25 UI scan)', async () => {
    render(<App />);
    await exampleToday();
    await screen.findByRole('region', { name: 'Regional model (CAMS) · not a station reading' });
    expect(unslottedDigits(screen.getByRole('main').textContent ?? '', replay, [heroSlot, regionalSlot])).toBe('');
  });

  it("I can't change this pins the errand, bumps the revision and removes the saving", async () => {
    render(<App />);
    await exampleToday();
    const hero = screen.getByRole('region', { name: 'Your best move today' });
    fireEvent.click(within(hero).getByRole('button', { name: "I can't change this" }));
    await waitFor(() => expect(screen.getByText(/No change claimed/)).toBeInTheDocument());
    expect(screen.getByText('Kept as is — saving removed')).toBeInTheDocument();
    const posted = lastPlanRequest();
    expect(posted.profile.revision).toBe(1);
    expect(posted.profile.fixed.map((e) => e.id)).toEqual(['pickup', 'errand']);
    expect(screen.queryByText(/25\.5/)).not.toBeInTheDocument();
  });

  it('R29: without consent the plan and a checked-answer explanation still work', async () => {
    render(<App />);
    await exampleToday();
    fireEvent.click(screen.getByRole('button', { name: 'Explain this plan' }));
    expect(await screen.findByText('Checked answer')).toBeInTheDocument();
    const sent = calls.find((c) => c.url === '/v1/ai/explain')?.body as { consent: { allow_remote: boolean } };
    expect(sent.consent.allow_remote).toBe(false);
  });

  it('reset clears state and a late plan response is dropped', async () => {
    let release: (r: Response) => void = () => undefined;
    serve((url) => {
      if (url === '/v1/plan') return new Promise<Response>((resolve) => (release = resolve));
      if (url === '/v1/session/reset') return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(json(CONDITIONS));
    });
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Try an example household' }));
    act(() => go('today'));
    await waitFor(() => expect(calls.some((c) => c.url === '/v1/plan')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Reset and clear my data' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/v1/session/reset')).toBe(true));
    await act(async () => release(json(replay)));
    expect(screen.queryByText(/25\.5/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My household' })).toBeInTheDocument();
    expect(screen.getByLabelText('Locality')).toHaveValue('');
  });
});

describe('screens and AI status (2.7)', () => {
  it('help, ask, RWA and sources have no serious axe findings', async () => {
    const { container } = render(<App />);
    for (const route of ['help', 'ask', 'rwa', 'sources']) {
      act(() => go(route));
      await screen.findAllByRole('heading', { level: 1 });
      expect(await seriousViolations(container)).toEqual([]);
    }
  });

  it('says whether answers are AI-written or checked templates', async () => {
    render(<App />);
    expect(await screen.findByText(/AI off — answers use checked templates/)).toBeInTheDocument();
    act(() => go('ask'));
    expect(await screen.findAllByText(/AI off — answers use checked templates/)).not.toHaveLength(0);
  });

  it('U-5: Ask lists what it can help with and shows the AI status as a chip', async () => {
    render(<App />);
    act(() => go('ask'));
    const help = await screen.findByRole('region', { name: 'What I can help with' });
    expect(within(help).getAllByRole('listitem')).toHaveLength(4);
    expect(await screen.findByText('AI off — answers use checked templates', { selector: '.chip, .chip *' })).toBeInTheDocument();
  });

  it('U-5: before any choice the RWA screen shows a preview labelled "Example notice"', async () => {
    serve(async (url) => (url === '/v1/ai/notice' ? json(notice) : json(CONDITIONS)));
    render(<App />);
    act(() => go('rwa'));
    expect(await screen.findByText('Example notice')).toBeInTheDocument();
    expect(await screen.findByText(/Recorded on a past day: this notice describes that day/)).toBeInTheDocument();
    const sent = calls.find((c) => c.url === '/v1/ai/notice')?.body as Record<string, unknown>;
    expect(sent.consent).toEqual({ adult_managed: false, allow_remote: false });
    expect(sent.safety).toBeNull();
  });

  it('ALIGN-04 G-4: an AI-written answer says how many checked sources it is written from', async () => {
    serve(async (url) =>
      url === '/v1/ai/ask' ? json({ ...ask, mode: 'model', reason: null, citations: ['plants.review', 'health.india'] }) : json(CONDITIONS),
    );
    render(<App />);
    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Do plants clean smoke?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('AI-written from 2 checked sources')).toBeInTheDocument();
  });

  it('ALIGN-04 G-3: after a provider failure the AI chip says AI is unavailable, never silently', async () => {
    render(<App />);
    act(() => go('ask'));
    statusBody = {
      ...STATUS_OFF,
      providerEnabled: true,
      mode: 'model',
      lastProvider: { outcome: 'http_error', reason: 'http_error', at: '2026-11-27T09:00:00+00:00' },
    };
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Do plants clean smoke?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findAllByText(/AI unavailable right now — showing checked answers/)).not.toHaveLength(0);
  });
});

describe('A09 RWA notice', () => {
  it('drafts from ticked public facts as React text, sends no household data and copies on request', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const injected: AIResult = {
      ...notice,
      rendered: [...notice.rendered, { text: '<b>bold</b>', lang: 'en', slot_ids: [], source_ids: [] }],
    };
    serve(async (url) => (url === '/v1/ai/notice' ? json(injected) : json(replay)));
    const { container } = render(<App />);
    act(() => go('rwa'));
    expect(await screen.findByRole('button', { name: 'Draft notice' })).toBeDisabled();
    expect(screen.getByText(/Only public information appears in the notice/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Locality'), { target: { value: 'anand_vihar' } });
    fireEvent.click(screen.getByLabelText('A free, no-spend step'));
    fireEvent.click(screen.getByRole('button', { name: 'हिन्दी' }));
    fireEvent.click(screen.getByRole('button', { name: 'Draft notice' }));
    // The example notice (U-5) is requested first with include null; the draft is the ticked request.
    const drafted = () => calls.filter((c) => c.url === '/v1/ai/notice' && (c.body as { include: unknown }).include !== null);
    await waitFor(() => expect(drafted()).toHaveLength(1));
    expect(await screen.findByText(/Recorded on a past day: this notice describes that day/)).toBeInTheDocument();
    expect(screen.getByText(/188 µg\/m³/)).toBeInTheDocument();
    expect(screen.getByText('<b>bold</b>')).toBeInTheDocument();
    expect(screen.getByText('Checked answer')).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
    const body = drafted()[0]?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['as_of', 'consent', 'include', 'language', 'locality', 'safety', 'ventilation']);
    expect(body.include).toEqual(['local_pm', 'order_asof']);
    expect(body.language).toBe('hi');
    expect(body.safety).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    const aiCalls = calls.filter((c) => c.url.startsWith('/v1/ai/')).length;
    fireEvent.click(screen.getByRole('button', { name: 'Copy notice' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Copied. Nothing was sent.')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith('/v1/ai/')).length).toBe(aiCalls);
  });
});

describe('Ask and sources', () => {
  it('answers before any household is set up; the drawer shows exact provenance and returns focus', async () => {
    render(<App />);
    act(() => go('ask'));
    fireEvent.click(await screen.findByRole('button', { name: 'Paudhe se dhuaan saaf hota hai kya?' }));
    expect(await screen.findByText(/houseplants clean room air far too slowly/)).toBeInTheDocument();
    const sent = calls.find((c) => c.url === '/v1/ai/ask')?.body as { safety: unknown };
    expect(sent.safety).toBeNull();
    expect(screen.getByText('Checked answer')).toBeInTheDocument();
    const pill = await screen.findByRole('button', { name: 'Cummings & Waring' });
    expect(screen.queryByText(/plants\.review/)).not.toBeInTheDocument();
    fireEvent.click(pill);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cummings & Waring' })).toBeInTheDocument();
    expect(within(dialog).getByText('J Expo Sci Environ Epidemiol 2020; abstract')).toBeInTheDocument();
    expect(within(dialog).getByText('plants.review')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(pill).toHaveFocus());
  });

  it('the Sources & data page lists every source, the archive hashes and missing hour, and checks headers', async () => {
    render(<App />);
    act(() => go('sources'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sources & data' })).toBeInTheDocument();
    expect(await screen.findByText(provenance.raw.sha256)).toBeInTheDocument();
    expect(screen.getByText(provenance.derived.sha256)).toBeInTheDocument();
    expect(screen.getByText('11:00–12:00 IST, 12 Nov 2026')).toBeInTheDocument();
    expect(screen.getByText(provenance.distributor, { selector: 'dd' })).toBeInTheDocument();
    for (const source of sourcesDoc.sources) expect(screen.getByText(source.id)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check response headers now' }));
    expect(await screen.findByText('nosniff')).toBeInTheDocument();
    expect(screen.getByText('no-referrer')).toBeInTheDocument();
    expect(screen.getByText(/Not sent: this connection is plain HTTP/)).toBeInTheDocument();
  });
});

describe('Hindi screens (F4)', () => {
  /** Latin words of four or more letters that stay as they are on Hindi screens: network and model acronyms. */
  const LATIN_ALLOWED = new Set(['CAMS', 'GRAP', 'CPCB', 'DPCC', 'OpenAQ', 'HTTP', 'HTTPS']);
  const LABEL_ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'];
  const MIN_LETTERS = 4;
  const AIR_HI = 'आपकी साँस की हवा';

  /** Every Latin word of four or more letters in text or labels outside a lang="en", "hi-Latn" or "" mark. */
  function untranslated(where: string): string[] {
    const found: string[] = [];
    const check = (text: string, el: Element) => {
      if (el.closest('code, script, style')) return;
      if (el.closest('[lang]')?.getAttribute('lang') !== 'hi') return;
      for (const word of text.match(/[A-Za-z][A-Za-z’'-]*[A-Za-z]/g) ?? [])
        if (word.replace(/[^A-Za-z]/g, '').length >= MIN_LETTERS && !LATIN_ALLOWED.has(word))
          found.push(`${where}: ${word} in “${text.trim()}”`);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (node.parentElement) check(node.textContent ?? '', node.parentElement);
    for (const el of document.body.querySelectorAll('*'))
      for (const name of LABEL_ATTRIBUTES) {
        const value = el.getAttribute(name);
        if (value) check(value, el);
      }
    return found;
  }

  /** Switch to Hindi; the dictionary loads on demand, so wait until the page says lang="hi". */
  async function toHindi() {
    fireEvent.click(screen.getByRole('button', { name: 'हिं' }));
    await waitFor(() => expect(document.documentElement.lang).toBe('hi'));
  }

  it('U-5: in Hindi the suggestion pills are Hindi questions and are sent in Hindi', async () => {
    render(<App />);
    await toHindi();
    act(() => go('ask'));
    fireEvent.click(await screen.findByRole('button', { name: 'क्या पौधे धुआँ साफ़ करते हैं?' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/v1/ai/ask')).toBe(true));
    const sent = calls.find((c) => c.url === '/v1/ai/ask')?.body as Record<string, unknown>;
    expect(sent.question).toBe('क्या पौधे धुआँ साफ़ करते हैं?');
    expect(sent.language).toBe('hi');
  });

  it('A11_no_untranslated_strings: every screen in Hindi shows no English outside lang marks', async () => {
    render(<App />);
    await toHindi();
    const found = untranslated('setup step 1');
    fireEvent.change(screen.getByLabelText('इलाका'), { target: { value: 'anand_vihar' } });
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें' }));
    found.push(...untranslated('setup step 2'));
    fireEvent.click(screen.getByLabelText('घर के अंदर कुछ नहीं जल रहा'));
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें' }));
    found.push(...untranslated('setup step 3'));
    fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें' }));
    found.push(...untranslated('setup step 4'));
    fireEvent.click(screen.getByRole('button', { name: 'मेरी योजना बनाएँ' }));
    await screen.findByRole('article', { name: AIR_HI });
    found.push(...untranslated('today (own household)'));

    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('आपका सवाल'), { target: { value: 'Do plants clean the air?' } });
    fireEvent.click(screen.getByRole('button', { name: 'पूछें' }));
    await screen.findByText(ask.rendered[0]!.text);
    found.push(...untranslated('ask'));

    act(() => go('rwa'));
    fireEvent.click(await screen.findByRole('button', { name: 'सूचना बनाएँ' }));
    await screen.findByText(notice.rendered[1]!.text);
    found.push(...untranslated('rwa notice'));

    act(() => go('help'));
    await screen.findByRole('heading', { level: 1 });
    found.push(...untranslated('help'));

    act(() => go('sources'));
    await screen.findByText(provenance.raw.sha256);
    found.push(...untranslated('sources & data'));

    act(() => go('profile'));
    await screen.findByRole('heading', { level: 1 });
    found.push(...untranslated('household summary'));

    cleanup();
    window.location.hash = '#/profile';
    render(<App />);
    await toHindi();
    fireEvent.click(screen.getByRole('button', { name: 'उदाहरण घर देखें' }));
    act(() => go('today'));
    await screen.findByRole('article', { name: AIR_HI });
    found.push(...untranslated('today (example household)'));
    act(() => go('profile'));
    await screen.findByRole('heading', { level: 1 });
    found.push(...untranslated('example household summary'));

    act(() => go('ask'));
    fireEvent.change(await screen.findByLabelText('आपका सवाल'), { target: { value: 'ghar mein aag lagi hai' } });
    fireEvent.click(screen.getByRole('button', { name: 'पूछें' }));
    await screen.findByRole('alert');
    found.push(...untranslated('emergency (fire)'));
    fireEvent.click(screen.getByRole('button', { name: 'सुरक्षा मदद से बाहर निकलें' }));
    found.push(...untranslated('leave safety question'));

    expect(found).toEqual([]);
  });
});
