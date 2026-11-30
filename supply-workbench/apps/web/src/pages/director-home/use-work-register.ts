import type { LocalDate } from '@sw/domain';
import { useEffect, useState } from 'react';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { loadWorkLines, workRows, type WorkRow } from './work-register.js';

type Load = { kind: 'ready'; rows: WorkRow[] } | { kind: 'error'; message: string };
export function useWorkRegister(today: LocalDate) {
  const [load, setLoad] = useState<Load>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadWorkLines('all', controller.signal).then((lines) => {
      if (!controller.signal.aborted) setLoad({ kind: 'ready', rows: workRows(lines, today) });
    }).catch((error: unknown) => {
      const failure = readFailureOf(error);
      if (!controller.signal.aborted) setLoad({ kind: 'error', message: failure === null ? '读取已中断，请重试。' : failureText(failure) });
    });
    return () => controller.abort();
  }, [today, revision]);
  return { load, isInitialPending: revision === 0 && load === undefined, retry: () => { setLoad(undefined); setRevision((value) => value + 1); } };
}
