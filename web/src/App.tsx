/**
 * App shell: hash routes, landmarks, skip link, replay badge, Get help, reset, offline banner.
 * An emergency or urgent safety result jumps to Help and clears previous cards.
 */
import { Suspense, lazy, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { resetSession } from './api';
import { t } from './copy';
import Help from './Help';
import { useOnline } from './offline';
import Profile from './Profile';
import { initialState, reducer, type Route } from './state';
import Today from './Today';

const Ask = lazy(() => import('./Ask'));
const Rwa = lazy(() => import('./Rwa'));
const ROUTES: Route[] = ['profile', 'today', 'ask', 'rwa', 'help'];

function readRoute(): Route {
  const hash = window.location.hash.replace(/^#\//, '');
  return (ROUTES as string[]).includes(hash) ? (hash as Route) : 'profile';
}

/** Root component. */
export default function App() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const [route, setRoute] = useState<Route>(readRoute);
  const online = useOnline();
  const main = useRef<HTMLElement>(null);
  const lang = state.request.profile.language;

  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'hi' ? 'hi' : 'en';
  }, [lang]);

  const navigate = useCallback((next: Route) => {
    window.location.hash = `#/${next}`;
    setRoute(next);
  }, []);

  async function reset() {
    dispatch({ type: 'reset' });
    try {
      await resetSession();
    } catch {
      // Offline: local state is already cleared; the server partition expires on its own.
    }
    navigate('profile');
  }

  const props = { state, dispatch, navigate };
  const urgent = state.safety !== null && state.safety.state !== 'clear';
  const screen =
    route === 'help' ? (
      <Help alert={state.safety} />
    ) : route === 'today' ? (
      <Today {...props} />
    ) : route === 'ask' ? (
      <Ask {...props} />
    ) : route === 'rwa' ? (
      <Rwa {...props} />
    ) : (
      <Profile {...props} />
    );

  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        {t('skip', lang)}
      </a>
      <header className="top">
        <p className="brand">{t('appName', lang)}</p>
        {state.request.context.mode === 'archive' ? (
          <p className="badge" role="note">
            <span aria-hidden="true">⏪ </span>
            {t('replayBadge', lang)} · {state.plan?.slots.find((s) => s.id === 'replay.date')?.display ?? state.request.context.as_of}
          </p>
        ) : null}
        <nav aria-label="Main">
          <ul>
            {(['profile', 'today', 'ask', 'rwa'] as const).map((r) => (
              <li key={r}>
                <a href={`#/${r}`} aria-current={route === r ? 'page' : undefined}>
                  {t(r === 'profile' ? 'navProfile' : r === 'today' ? 'navToday' : r === 'ask' ? 'navAsk' : 'navRwa', lang)}
                </a>
              </li>
            ))}
            <li>
              <a href="#/help" className={urgent ? 'help-link urgent' : 'help-link'} aria-current={route === 'help' ? 'page' : undefined}>
                <span aria-hidden="true">✚ </span>
                {t('getHelp', lang)}
              </a>
            </li>
          </ul>
        </nav>
      </header>
      {!online ? (
        <p className="offline" role="status">
          {t('offline', lang)}
        </p>
      ) : null}
      <main id="main" ref={main} tabIndex={-1}>
        <Suspense fallback={<p role="status">{t('loading', lang)}</p>}>{screen}</Suspense>
      </main>
      <footer>
        <p>{t('reviewNote', lang)} Emergency copy: clinical and language review pending.</p>
        <button type="button" onClick={reset}>
          Reset and clear my data
        </button>
        <p>
          Monitoring data: CPCB/DPCC via EnviroCatalysts. Fonts: Noto (<a href="/OFL.txt">OFL</a>).
        </p>
      </footer>
    </>
  );
}
