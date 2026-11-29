import { useEffect, useState } from 'react';
import { failureText, readFailureOf } from '../../shared/api/reads.js';

type BoardRead<T> = (signal: AbortSignal) => Promise<T>;

export type BoardLoad<T> = {
  readonly state: {
    readonly loaded: T | null;
    readonly error: string | undefined;
    readonly isUpdating: boolean;
  };
  readonly reload: () => void;
};

export function useBoardLoad<T>(load: BoardRead<T>, isEnabled: boolean): BoardLoad<T> {
  const [result, setResult] = useState<{
    readonly load: BoardRead<T>;
    readonly revision: number;
    readonly loaded: T | null;
    readonly error: string | undefined;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isEnabled) return;
    const request = new AbortController();
    void load(request.signal).then(
      (loaded) => {
        if (!request.signal.aborted) setResult({ load, revision, loaded, error: undefined });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setResult((previous) => ({ load, revision, loaded: previous?.loaded ?? null, error: boardFailure(error) }));
      },
    );
    return () => request.abort();
  }, [load, revision, isEnabled]);
  const isUpdating = result?.load !== load || result.revision !== revision;
  return {
    state: { loaded: result?.loaded ?? null, error: isUpdating ? undefined : result.error, isUpdating },
    reload: () => setRevision((value) => value + 1),
  };
}

function boardFailure(error: unknown): string {
  const failure = readFailureOf(error);
  return failure === null ? '看板没有载入' : failureText(failure);
}
