/**
 * App root: hash routes inside the shell. A first visit opens the blank household setup. An
 * emergency or urgent safety result jumps to Help and clears previous cards; Ask, RWA and
 * Sources & data load lazily.
 */
import { Suspense, lazy, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { resetSession } from './api';
import { AppShell } from './components/AppShell';
import { t } from './copy';
import { LangContext, prepareLanguage, translate } from './i18n';
import { localityLabel } from './localities';
import Help from './Help';
import { useOnline } from './offline';
import Profile from './Profile';
import { initialState, reducer, type Route } from './state';
import { aiStatusText, useStatus } from './status';
import Today from './Today';

const Ask = lazy(() => import('./Ask'));
const Rwa = lazy(() => import('./Rwa'));
const Sources = lazy(() => import('./DataSources'));
const ROUTES: Route[] = ['profile', 'today', 'ask', 'rwa', 'help', 'sources'];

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
  const status = useStatus();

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
  const context = state.request.context.mode === 'archive' ? `${t('recordedOn', lang)} ${date}` : translate('Latest data', lang);
  const place = state.answered.locality ? localityLabel(state.request.profile.locality, lang) : null;
  const household =
    state.household === 'example'
      ? `${t('exampleHousehold', lang)} · ${place ?? ''}`
      : state.household === 'user' && place
        ? `${t('yourHousehold', lang)} · ${place}`
        : t('noHousehold', lang);
  const screen =
    route === 'help' ? (
      <Help {...props} />
    ) : route === 'sources' ? (
      <Sources />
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
    <LangContext.Provider value={lang}>
      <AppShell
        route={route}
        lang={lang}
        context={context}
        household={household}
        aiStatus={translate(aiStatusText(status), lang)}
        online={online}
        mainRef={main}
        onLang={(next) => void prepareLanguage(next).then(() => dispatch({ type: 'profile', changes: { language: next } }))}
        onReset={reset}
      >
        <Suspense fallback={<p role="status">{t('loading', lang)}</p>}>{screen}</Suspense>
      </AppShell>
    </LangContext.Provider>
  );
}
