import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { homeWorkParams, initialHomeWork, readHomeWork, type HomeWorkLocation } from './home-location.js';

// Navigation timing describes the document load. Consume a homepage reload once so SPA Back still restores the entry.
let isInitialHomeReload = typeof window !== 'undefined' && /^\/home\/?$/u.test(window.location.pathname)
  && window.performance.getEntriesByType?.('navigation').some((entry) => 'type' in entry && entry.type === 'reload') === true;

export function useHomeWorkLocation(unassignedExists: boolean | undefined) {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const requested = readHomeWork(params);
  const reset = isInitialHomeReload;
  const noUnassigned = requested.scope === 'unassigned' && unassignedExists === false;
  const location = reset ? initialHomeWork : noUnassigned ? { ...requested, scope: initialHomeWork.scope } : requested;
  const canonicalSearch = homeWorkParams(location, params).toString();

  useEffect(() => {
    if (!isInitialHomeReload && !noUnassigned) return;
    isInitialHomeReload = false;
    if (canonicalSearch !== new URLSearchParams(search).toString()) {
      void navigate({ pathname, search: canonicalSearch, hash }, { replace: true, preventScrollReset: true, state });
    }
  }, [canonicalSearch, hash, navigate, noUnassigned, pathname, search, state]);

  return { location, changeLocation: (next: HomeWorkLocation) => {
    void navigate({ pathname, search: homeWorkParams(next, params).toString(), hash }, { replace: true, preventScrollReset: true, state });
  } };
}
