/**
 * App shell: sticky top bar (brand, replay context, language switch, Get help), desktop tabs,
 * mobile bottom tab bar, global banners, main landmark and footer.
 */
import { Archive, CalendarClock, House, LifeBuoy, Megaphone, MessageCircleQuestion, Phone, type LucideIcon } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import type { Lang } from '../copy';
import { t } from '../copy';
import type { Route } from '../state';
import { BrandMark } from './icons';
import { Banner, Button } from './ui';

const TABS: { route: Route; label: string; icon: LucideIcon }[] = [
  { route: 'profile', label: 'Household', icon: House },
  { route: 'today', label: 'Today', icon: CalendarClock },
  { route: 'ask', label: 'Ask', icon: MessageCircleQuestion },
  { route: 'rwa', label: 'RWA notice', icon: Megaphone },
];

/** The replay context pill with a disclosure explaining what replay means. */
export function ContextPill({ text }: { text: string }) {
  return (
    <details className="context">
      <summary>
        <Archive size={16} aria-hidden="true" />
        {text}
      </summary>
      <div className="context__panel">
        <p>
          This is a historical replay: real hourly station readings from a past day, shown as they were recorded. Nothing here is a forecast
          for today.
        </p>
      </div>
    </details>
  );
}

/** Sticky top bar. */
export function TopBar({ context, lang, onLang }: { context: string; lang: Lang; onLang: (lang: 'en' | 'hi') => void }) {
  return (
    <header className="topbar">
      <div className="topbar__inner">
        <a className="brand" href="#/profile">
          <BrandMark />
          <span className="brand__name">{t('appName', lang)}</span>
        </a>
        <ContextPill text={context} />
        <span className="topbar__spacer" />
        <div className="lang" role="group" aria-label="Language">
          <button type="button" aria-pressed={lang !== 'hi'} onClick={() => onLang('en')}>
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

/** Desktop segmented tabs. */
export function TabNav({ route }: { route: Route }) {
  return (
    <nav className="tabnav" aria-label="Main">
      <ul>
        {TABS.map((tab) => (
          <li key={tab.route}>
            <a href={`#/${tab.route}`} aria-current={route === tab.route ? 'page' : undefined}>
              <tab.icon size={18} aria-hidden="true" />
              {tab.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Mobile bottom tab bar, with Help as a red tab. */
export function BottomNav({ route }: { route: Route }) {
  return (
    <nav className="bottomnav" aria-label="Main (mobile)">
      <ul>
        {TABS.map((tab) => (
          <li key={tab.route}>
            <a href={`#/${tab.route}`} aria-current={route === tab.route ? 'page' : undefined}>
              <tab.icon size={22} aria-hidden="true" />
              {tab.label}
            </a>
          </li>
        ))}
        <li>
          <a className="bottomnav__help" href="#/help" aria-current={route === 'help' ? 'page' : undefined}>
            <LifeBuoy size={22} aria-hidden="true" />
            Help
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
  online,
  mainRef,
  onLang,
  onReset,
  children,
}: {
  route: Route;
  lang: Lang;
  context: string;
  online: boolean;
  mainRef: RefObject<HTMLElement>;
  onLang: (lang: 'en' | 'hi') => void;
  onReset: () => void;
  children: ReactNode;
}) {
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
      <TabNav route={route} />
      <main id="main" className="main" ref={mainRef} tabIndex={-1}>
        <div className="mobile-context">
          <ContextPill text={context} />
        </div>
        {!online ? <Banner tone="offline">{t('offline', lang)}</Banner> : null}
        {children}
      </main>
      <footer className="footer">
        <p>
          Monitoring data: CPCB/DPCC via EnviroCatalysts. Fonts: Plus Jakarta Sans and Noto (<a href="/OFL.txt">SIL OFL</a>). Hindi draft —
          review pending. Emergency copy: clinical and language review pending.
        </p>
        <Button small variant="secondary" onClick={onReset}>
          Reset and clear my data
        </Button>
      </footer>
      <BottomNav route={route} />
    </>
  );
}
