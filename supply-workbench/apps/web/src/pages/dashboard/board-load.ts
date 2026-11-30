import { useEffect, useState } from 'react';
import { failureText, readFailureOf } from '../../shared/api/reads.js';

type BoardRead<T> = (signal: AbortSignal) => Promise<T>;

type BoardOutcome<T> =
  | { readonly kind: 'ready'; readonly data: T }
  | { readonly kind: 'error'; readonly message: string };

export type BoardState<T> =
  | BoardOutcome<T>
  | { readonly kind: 'loading'; readonly previous: BoardOutcome<T> | null };

export type BoardLoad<T> = { readonly state: BoardState<T>; readonly reload: () => void };

export function useBoardLoad<T>(load: BoardRead<T>, isEnabled = true): BoardLoad<T> {
  const [result, setResult] = useState<{
    readonly load: BoardRead<T>;
    readonly revision: number;
    readonly outcome: BoardOutcome<T>;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isEnabled) return;
    const request = new AbortController();
    function settle(outcome: BoardOutcome<T>) {
      if (!request.signal.aborted) setResult({ load, revision, outcome });
    }
    void load(request.signal).then(
      (data) => settle({ kind: 'ready', data }),
      (error: unknown) => settle({ kind: 'error', message: boardFailure(error) }),
    );
    return () => request.abort();
  }, [load, revision, isEnabled]);
  return {
    state: result?.load === load && result.revision === revision
      ? result.outcome
      : { kind: 'loading', previous: result?.outcome ?? null },
    reload: () => setRevision((value) => value + 1),
  };
}

export function isInitialRead(state: BoardState<unknown>): boolean {
  return state.kind === 'loading' && state.previous === null;
}

function boardFailure(error: unknown): string {
  const failure = readFailureOf(error);
  return failure === null ? '请重试。' : failureText(failure);
}
