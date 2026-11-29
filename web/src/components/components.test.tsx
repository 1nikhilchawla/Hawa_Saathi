import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { House } from 'lucide-react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Plan } from '../api';
import fixtures from '../fixtures/server.json';
import { helpLines } from '../safety';
import { AppShell, BottomNav, TabNav, TopBar } from './AppShell';
import { EmergencyHero } from './EmergencyHero';
import { RangeBar } from './RangeBar';
import { Stepper } from './Stepper';
import { Banner, Button, Card, ChoiceTile, ReceiptTile, Skeleton, StateChip, Toast, Toggle } from './ui';

const plan = fixtures.replay as unknown as Plan;
const receipt = (metric: string) => plan.receipts.find((r) => r.metric === metric)!;

afterEach(cleanup);

async function clean(container: HTMLElement) {
  const results = await axe(container);
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

describe('Button', () => {
  it('renders each variant at a usable size and disables while loading', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <>
        <Button variant="primary" onClick={onClick}>
          Primary
        </Button>
        <Button variant="danger" loading>
          Busy
        </Button>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Primary' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Busy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Primary' })).toHaveClass('btn', 'btn--primary');
    expect(await clean(container)).toEqual([]);
  });

  it('keeps a loading button disabled when disabled is explicitly false', () => {
    const { rerender } = render(
      <Button loading disabled={false}>
        Continue
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    rerender(<Button disabled={false}>Continue</Button>);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });
});

describe('Card, StateChip, Banner, Skeleton, Toast', () => {
  it('pairs every state colour with a word and hides decorative icons', async () => {
    const { container } = render(
      <Card id="c" title="Card title" icon={House}>
        <StateChip state="known_zero" />
        <StateChip state="unknown" />
        <Banner tone="warn">Stale reading</Banner>
        <Skeleton kind="hero" />
        <Toast message="Copied" />
      </Card>,
    );
    expect(screen.getByRole('region', { name: 'Card title' })).toBeInTheDocument();
    expect(screen.getByText('No change')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Stale reading');
    expect(screen.getByText('Copied').closest('[aria-live="polite"]')).not.toBeNull();
    container.querySelectorAll('svg').forEach((svg) => expect(svg).toHaveAttribute('aria-hidden', 'true'));
    expect(await clean(container)).toEqual([]);
  });
});

describe('Toggle and ChoiceTile', () => {
  it('are native, labelled controls', async () => {
    const onToggle = vi.fn();
    const onChoose = vi.fn();
    const { container } = render(
      <fieldset>
        <legend>Pick</legend>
        <Toggle label="The car still went" checked={false} onChange={onToggle} />
        <ChoiceTile
          name="x"
          value="gas_heater"
          checked={false}
          onChange={onChoose}
          icon={House}
          label="Gas heater"
          hint="A heater burning gas"
        />
      </fieldset>,
    );
    fireEvent.click(screen.getByRole('switch', { name: 'The car still went' }));
    expect(onToggle).toHaveBeenCalledWith(true);
    const radio = screen.getByRole('radio', { name: 'Gas heater' });
    expect(radio).toHaveAccessibleDescription('A heater burning gas');
    expect(radio).toHaveAttribute('value', 'gas_heater');
    expect(radio).not.toBeChecked();
    fireEvent.click(radio);
    expect(onChoose).toHaveBeenCalled();
    expect(await clean(container)).toEqual([]);
  });
});

describe('ReceiptTile and RangeBar', () => {
  it('shows the hero number with one plain state chip; the exact label stays in the drawer', async () => {
    const meal = receipt('meal_direct_pm25');
    const { container } = render(
      <ReceiptTile title="Pollution you release" receipt={meal} onOpen={vi.fn()}>
        <RangeBar low={meal.low_slot!} central={meal.delta_slot!} high={meal.high_slot!} />
      </ReceiptTile>,
    );
    const tile = screen.getByRole('article', { name: 'Pollution you release' });
    expect(tile).toHaveTextContent('7.74 g PM2.5 less');
    expect(tile).toHaveTextContent('Estimate');
    expect(tile).not.toHaveTextContent('study-based scenario');
    expect(tile.querySelectorAll('.chip')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'Central 7.74 g PM2.5, range 2.86 to 12.50' })).toBeInTheDocument();
    expect(screen.getByText('study sensitivity range, not a confidence interval')).toBeInTheDocument();
    expect(await clean(container)).toEqual([]);
  });
});

describe('C06 travel mode not entered', () => {
  it('shows an unknown errand receipt as "Not entered", never as 0 g', () => {
    const errand = receipt('errand_direct_pm25');
    const missing = { ...errand, state: 'unknown' as const, delta_slot: null, reason_id: 'mode_not_entered' };
    render(<ReceiptTile title="Pollution you release" receipt={missing} onOpen={vi.fn()} />);
    const tile = screen.getByRole('article', { name: 'Pollution you release' });
    expect(tile).toHaveTextContent('Not entered');
    expect(tile).toHaveTextContent('How you travel was not entered');
    expect(tile).not.toHaveTextContent('0 g');
  });
});

describe('Stepper', () => {
  it('says which step is current', async () => {
    const { container } = render(<Stepper steps={['Safety', 'Language & place', 'Your day', 'Events']} current={1} />);
    expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
    expect(screen.getByText(/Language & place/).closest('li')).toHaveAttribute('aria-current', 'step');
    expect(await clean(container)).toEqual([]);
  });
});

describe('EmergencyHero', () => {
  it('is an assertive alert whose instruction heading takes focus, with a white tel: call button', async () => {
    const { container } = render(<EmergencyHero active lines={helpLines(['co'])} number="112" showOther />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Move everyone into fresh air now.');
    expect(alert).toHaveTextContent('Routine suggestions are paused.');
    expect(screen.getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');
    expect(screen.getByText(/सभी लोग तुरंत/)).toHaveAttribute('lang', 'hi');
    expect(await clean(container)).toEqual([]);
  });

  it('U-4: shows only the active language until the other is asked for; Call 112 keeps both labels', () => {
    render(<EmergencyHero active lines={helpLines(['co'])} number="112" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Move everyone into fresh air now.');
    expect(screen.queryByText(/सभी लोग तुरंत/)).toBeNull();
    const call = screen.getByRole('link', { name: /Call 112/ });
    expect(call).toHaveTextContent('Call 112');
    expect(call).toHaveTextContent('112 पर फ़ोन करें');
  });
});

describe('AppShell, TopBar, TabNav, BottomNav', () => {
  it('marks the current tab, keeps Get help visible and switches language', async () => {
    const onLang = vi.fn();
    const { container } = render(
      <AppShell
        route="today"
        lang="en"
        context="Recorded on 12 Nov 2026"
        household="Example household · Anand Vihar, Delhi"
        aiStatus="AI off — answers use checked templates"
        online
        mainRef={createRef()}
        onLang={onLang}
        onReset={vi.fn()}
      >
        <h1>Today</h1>
      </AppShell>,
    );
    expect(screen.getAllByRole('link', { name: 'Today' })[0]).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Get help' })).toHaveAttribute('href', '#/help');
    expect(screen.getByRole('navigation', { name: 'Main (mobile)' })).toBeInTheDocument();
    expect(screen.getAllByText('Example household · Anand Vihar, Delhi').length).toBeGreaterThan(0);
    expect(screen.getByText(/AI off — answers use checked templates/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Sources & data' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'हिं' }));
    expect(onLang).toHaveBeenCalledWith('hi');
    expect(await clean(container)).toEqual([]);
  });

  it('exports the parts individually', () => {
    render(
      <>
        <TopBar context="ctx" lang="hi" onLang={vi.fn()} />
        <TabNav route="ask" household="No household yet" />
        <BottomNav route="help" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'हिं' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('aria-current', 'page');
  });

  it('U-3: the phone tab bar keeps the full name "RWA notice" for assistive tech and carries a short "RWA" label', () => {
    render(<BottomNav route="today" />);
    const nav = screen.getByRole('navigation', { name: 'Main (mobile)' });
    const rwa = within(nav).getByRole('link', { name: 'RWA notice' });
    expect(within(rwa).getByText('RWA', { selector: '.nav-label--short' })).toBeInTheDocument();
    expect(within(rwa).getByText('RWA notice', { selector: '.nav-label--full' })).toBeInTheDocument();
  });
});
