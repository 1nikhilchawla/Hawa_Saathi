/**
 * App root: hash routes inside the shell. An emergency or urgent safety result jumps to Help and
 * clears previous cards; Ask and RWA load lazily.
 */
import { Suspense, lazy, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { resetSession } from './api';
import { AppShell } from './components/AppShell';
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
  const date =
    state.plan?.slots.find((s) => s.id === 'replay.date')?.display ??
    new Date(`${state.request.context.as_of}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const place = state.plan?.matched_station?.name.split(',')[0] ?? 'Anand Vihar';
  const context = state.request.context.mode === 'archive' ? `${t('replayBadge', lang)} · ${date} · ${place}` : 'Latest data';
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
    <AppShell
      route={route}
      lang={lang}
      context={context}
      online={online}
      mainRef={main}
      onLang={(next) => dispatch({ type: 'profile', changes: { language: next } })}
      onReset={reset}
    >
      <Suspense fallback={<p role="status">{t('loading', lang)}</p>}>{screen}</Suspense>
    </AppShell>
  );
}
