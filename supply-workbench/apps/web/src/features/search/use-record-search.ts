import { useEffect, useState } from 'react';
import { SearchResultSchema } from '@sw/contracts';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { searchGroups, type RecordGroup } from './hits.js';

type Response = { readonly kind: 'ready'; readonly groups: readonly RecordGroup[] } | { readonly kind: 'error' };
type State = Response | { readonly kind: 'idle' | 'loading' };

export function useRecordSearch(query: string) {
  const q = query.trim();
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ q: string; attempt: number; state: Response } | null>(null);
  useEffect(() => {
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const found = await apiGetWithSignal({ path: '/api/v1/search?view=records&q=' + encodeURIComponent(q),
          schema: SearchResultSchema, signal: controller.signal });
        if (!controller.signal.aborted) setResponse({ q, attempt, state: { kind: 'ready', groups: searchGroups(found, q) } });
      } catch {
        if (!controller.signal.aborted) setResponse({ q, attempt, state: { kind: 'error' } });
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [q, attempt]);
  let state: State = { kind: q.length < 2 ? 'idle' : 'loading' };
  if (q.length >= 2 && response?.q === q && response.attempt === attempt) state = response.state;
  return { state, retry: () => setAttempt((current) => current + 1) };
}
