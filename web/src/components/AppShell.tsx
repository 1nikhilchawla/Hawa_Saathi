/**
 * App shell: sticky top bar (brand, recorded-date context, language switch, Get help), desktop
 * tabs with the household label, mobile bottom tab bar, global banners, main landmark and a footer
 * with the AI status and the Sources & data link. Every string follows the chosen language.
 */
import { Archive, CalendarClock, House, LifeBuoy, Megaphone, MessageCircleQuestion, Phone, type LucideIcon } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import type { Lang } from '../copy';
import { t } from '../copy';
import { EN, Tx, useT } from '../i18n';
import type { Route } from '../state';
import { BrandMark } from './icons';
import { Banner, Button } from './ui';

/** Tabs; `short` is the visible label on phones under 420 px (the full label stays the name). */
const TABS: { route: Route; label: string; short?: string; icon: LucideIcon }[] = [
  { route: 'profile', label: 'Household', icon: House },
  { route: 'today', label: 'Today', icon: CalendarClock },
  { route: 'ask', label: 'Ask', icon: MessageCircleQuestion },
  { route: 'rwa', label: 'RWA notice', short: 'RWA', icon: Megaphone },
];

/** The recorded-date pill with a disclosure explaining what the readings are. */
export function ContextPill({ text }: { text: string }) {
  const tr = useT();
  return (
    <details className="context">
      <summary>
        <Archive size={16} aria-hidden="true" />
        {text}
      </summary>
      <div className="context__panel">
        <p>
          {tr(
            'These are real hourly readings recorded at a station on that day, shown as they were recorded. The live station feed is not connected, so nothing here is today’s reading.',
          )}{' '}
          <a href="#/sources">{tr('Sources & data')}</a>
        </p>
      </div>
    </details>
  );
}

/** Sticky top bar. */
export function TopBar({ context, lang, onLang }: { context: string; lang: Lang; onLang: (lang: 'en' | 'hi') => void }) {
  const tr = useT();
  return (
    <header className="topbar">
      <div className="topbar__inner">
        <a className="brand" href="#/profile">
          <BrandMark />
          <span className="brand__name">{t('appName', lang)}</span>
        </a>
        <ContextPill text={context} />
        <span className="topbar__spacer" />
        <div className="lang" role="group" aria-label={tr('Language')}>
          <button type="button" aria-pressed={lang !== 'hi'} onClick={() => onLang('en')} lang="en">
            EN
          </button>
          <button type="button" aria-pressed={lang === 'hi'} onClick={() => onLang('hi')} lang="hi">
            हिं
          </button>
        </div>
        <a className="btn btn--danger" href="#/help">
          <Phone size={18} aria-hidden="true" />
          {t('getHelp', lang)}
        </a>
      </div>
    </header>
  );
}

/** Desktop segmented tabs, with the household they apply to. */
export function TabNav({ route, household }: { route: Route; household: string }) {
  const tr = useT();
  return (
    <nav className="tabnav" aria-label={tr('Main')}>
      <p className="tabnav__household">
        <House size={16} aria-hidden="true" />
        {household}
      </p>
      <ul>
        {TABS.map((tab) => (
          <li key={tab.route}>
            <a href={`#/${tab.route}`} aria-current={route === tab.route ? 'page' : undefined}>
              <tab.icon size={18} aria-hidden="true" />
              {tr(tab.label)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Mobile bottom tab bar, with Help as a red tab. */
export function BottomNav({ route }: { route: Route }) {
  const tr = useT();
  return (
    <nav className="bottomnav" aria-label={tr('Main (mobile)')}>
      <ul>
        {TABS.map((tab) => (
          <li key={tab.route}>
            <a
              href={`#/${tab.route}`}
              aria-current={route === tab.route ? 'page' : undefined}
              aria-label={tab.short ? tr(tab.label) : undefined}
            >
              <tab.icon size={22} aria-hidden="true" />
              {tab.short ? (
                <>
                  <span className="nav-label--full">{tr(tab.label)}</span>
                  <span className="nav-label--short" aria-hidden="true" lang="en">
                    {tab.short}
                  </span>
                </>
              ) : (
                tr(tab.label)
              )}
            </a>
          </li>
        ))}
        <li>
          <a className="bottomnav__help" href="#/help" aria-current={route === 'help' ? 'page' : undefined}>
            <LifeBuoy size={22} aria-hidden="true" />
            {tr('Help')}
          </a>
        </li>
      </ul>
    </nav>
  );
}

/** The whole shell around a screen. */
export function AppShell({
  route,
  lang,
  context,
  household,
  aiStatus,
  online,
  mainRef,
  onLang,
  onReset,
  children,
}: {
  route: Route;
  lang: Lang;
  context: string;
  household: string;
  aiStatus: string;
  online: boolean;
  mainRef: RefObject<HTMLElement>;
  onLang: (lang: 'en' | 'hi') => void;
  onReset: () => void;
  children: ReactNode;
}) {
  const tr = useT();
  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {t('skip', lang)}
      </a>
      <TopBar context={context} lang={lang} onLang={onLang} />
      <TabNav route={route} household={household} />
      <main id="main" className="main" ref={mainRef} tabIndex={-1}>
        <div className="mobile-context">
          <ContextPill text={context} />
          <p className="meta">{household}</p>
        </div>
        {!online ? <Banner tone="offline">{t('offline', lang)}</Banner> : null}
        {children}
      </main>
      <footer className="footer">
        <p>
          <strong>{aiStatus}.</strong>{' '}
          <Tx
            text="Monitoring data: {network} via {distributor}."
            parts={{ network: <EN>CPCB/DPCC</EN>, distributor: <EN>EnviroCatalysts</EN> }}
          />{' '}
          <a href="#/sources">{tr('Sources & data')}</a>.{' '}
          <Tx
            text="Fonts: {fonts} ({licence})."
            parts={{
              fonts: <EN>Plus Jakarta Sans, Noto</EN>,
              licence: (
                <a href="/OFL.txt" lang="en">
                  SIL OFL
                </a>
              ),
            }}
          />{' '}
          {tr('Hindi draft — review pending. Emergency copy: clinical and language review pending.')}
        </p>
        <Button small variant="secondary" onClick={onReset}>
          {tr('Reset and clear my data')}
        </Button>
      </footer>
      <BottomNav route={route} />
    </>
  );
}
