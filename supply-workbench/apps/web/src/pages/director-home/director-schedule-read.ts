import { DirectorScheduleSchema } from '@sw/contracts';
import { useEffect, useState } from 'react';
import { apiErrorMessage, apiGetWithSignal } from '../../shared/api/client.js';

export const readDirectorSchedule = (signal: AbortSignal) =>
  apiGetWithSignal({ path: '/api/v1/dashboard/director/schedule', schema: DirectorScheduleSchema, signal });

type Load<T> = { value: T; error?: never } | { value?: never; error: string };

export type DirectorRead<T> = { readonly load: Load<T> | undefined; readonly isInitialPending: boolean; readonly retry: () => void };

export function useDirectorRead<T>(read: (signal: AbortSignal) => Promise<T>): DirectorRead<T> {
  const [load, setLoad] = useState<Load<T>>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then((value) => {
      if (!controller.signal.aborted) setLoad({ value });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoad({ error: apiErrorMessage(error) ?? '暂时无法读取' });
    });
    return () => controller.abort();
  }, [read, revision]);
  return { load, isInitialPending: revision === 0 && load === undefined, retry: () => { setLoad(undefined); setRevision((previous) => previous + 1); } };
}
