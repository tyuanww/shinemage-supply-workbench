import { useEffect, useRef, useState, type RefObject } from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router';
import { z } from 'zod';
import { followUpParams } from '../../../features/follow-up/index.js';
import { browserEntryIndex, useCanRestoreEntryFocus, usePreviousBrowserEntry } from '../../../shared/hooks/browser-entry-history.js';
import { readReturningLine } from '../detail/desk-navigation.js';
import { readFollowUpPreview, type FollowUpPreviewSession } from './follow-up-preview-url.js';
import type { useDeskLoad } from './use-desk-load.js';

const previewOriginSchema = z.object({ lineDeskPreviewOrigin: z.string() });
const lineDeskDepartureSchema = z.object({ lineDeskEntryKey: z.string(), lineDeskOriginId: z.string().min(1) });
type ResultLoad = ReturnType<typeof useDeskLoad>;
type FocusGuard = ReturnType<typeof useCanRestoreEntryFocus>;
type HistoryEntry = ReturnType<typeof usePreviousBrowserEntry>;
type ReturnTarget = { readonly kind: 'detail'; readonly lineId: string }
  | { readonly kind: 'preview'; readonly key: string; readonly lineId: string | null };

export function lineDeskPreviewOpenState(next: URLSearchParams) {
  const preview = readFollowUpPreview(next.toString());
  return preview === null ? undefined : { lineDeskPreviewOrigin: preview.lineId };
}

export function useLineDeskReturnFocus({ results, preview, load, isTemplateSettled }: {
  readonly results: RefObject<HTMLElement | null>;
  readonly preview: FollowUpPreviewSession;
  readonly load: ResultLoad;
  readonly isTemplateSettled: boolean;
}) {
  const location = useLocation();
  const navigation = useNavigationType();
  const previous = usePreviousBrowserEntry();
  const canRestore = useCanRestoreEntryFocus();
  const target = preview === null ? returnTargetOf({ location, navigation, previous }) : null;
  const { isWaitingForPreviewClose, onAfterPreviewClose } = usePreviewExit({ key: location.key, preview, target, canRestore });
  const isSettled = isTemplateSettled && load.kind !== 'pending';
  const destination = isWaitingForPreviewClose ? null : target;
  useRestoreTarget({ destination, results, canRestore, isSettled });
  return { notice: missingOrderNotice({ destination, isSettled, load }), onAfterPreviewClose };
}

function usePreviewExit({ key, preview, target, canRestore }: {
  readonly key: string; readonly preview: FollowUpPreviewSession; readonly target: ReturnTarget | null; readonly canRestore: FocusGuard;
}) {
  const [lastPreviewKey, setLastPreviewKey] = useState<string | null>(null);
  const [closedOnVisit, setClosedOnVisit] = useState<FocusGuard | null>(null);
  if (preview !== null && lastPreviewKey !== key) setLastPreviewKey(key);
  return {
    isWaitingForPreviewClose: target?.kind === 'preview' && target.key === lastPreviewKey && closedOnVisit !== canRestore,
    onAfterPreviewClose: () => setClosedOnVisit(() => canRestore),
  };
}

function useRestoreTarget({ destination, results, canRestore, isSettled }: {
  readonly destination: ReturnTarget | null; readonly results: RefObject<HTMLElement | null>;
  readonly canRestore: FocusGuard; readonly isSettled: boolean;
}) {
  const restored = useRef<typeof canRestore | null>(null);
  const shouldRestore = destination !== null && (destination.lineId === null || isSettled);
  const lineId = destination?.lineId ?? null;
  const selector = destination?.kind === 'preview' ? '[data-line-preview-trigger]' : 'th[scope="row"] a[href]';
  useEffect(() => {
    if (!shouldRestore || restored.current === canRestore) return;
    const frame = window.requestAnimationFrame(() => {
      const region = results.current;
      if (region === null) return;
      restored.current = canRestore;
      if (!canRestore()) return;
      const row = lineId === null ? undefined : [...region.querySelectorAll('tr[data-row-key]')]
        .find((candidate) => candidate.getAttribute('data-row-key') === lineId);
      (row?.querySelector<HTMLElement>(selector) ?? region).focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canRestore, lineId, results, selector, shouldRestore]);
}

function missingOrderNotice({ destination, isSettled, load }: {
  readonly destination: ReturnTarget | null; readonly isSettled: boolean; readonly load: ResultLoad;
}) {
  const lineId = destination?.lineId;
  if (!isSettled || !lineId || load.kind !== 'ready' || load.rows.some(({ id }) => id === lineId)) return undefined;
  return '原订单行已不在当前筛选结果中。';
}

function returnTargetOf({ location, navigation, previous }: {
  readonly location: ReturnType<typeof useLocation>; readonly navigation: ReturnType<typeof useNavigationType>; readonly previous: HistoryEntry;
}): ReturnTarget | null {
  const index = browserEntryIndex(location.key);
  const isPop = navigation === 'POP';
  const isAdjacent = index !== undefined && previous?.index !== undefined && Math.abs(index - previous.index) === 1;
  const closing = !isPop || isAdjacent ? previousPreviewFor({ previous, current: followUpParams(location.search, location.hash) }) : null;
  if (closing !== null) return { kind: 'preview', ...closing };
  const fromBack = isPop ? readLineDeskBackId({ key: location.key, index, departure: previous }) : null;
  const lineId = fromBack ?? readReturningLine(location.state);
  return lineId === null ? null : { kind: 'detail', lineId };
}

export function readLineDeskBackId({ key, index, departure }: {
  readonly key: string;
  readonly index: number | undefined;
  readonly departure: Pick<NonNullable<HistoryEntry>, 'pathname' | 'state' | 'index'> | undefined;
}): string | null {
  if (index === undefined || departure?.index !== index + 1 || matchPath('/lines/:id', departure.pathname) === null) return null;
  const origin = lineDeskDepartureSchema.safeParse(departure.state).data;
  return origin?.lineDeskEntryKey === key ? origin.lineDeskOriginId : null;
}

function previousPreviewFor({ previous, current }: {
  readonly previous: HistoryEntry;
  readonly current: URLSearchParams;
}) {
  if (previous === undefined || matchPath('/lines', previous.pathname) === null) return null;
  const preview = readFollowUpPreview(followUpParams(previous.search, previous.hash).toString());
  if (preview === null) return null;
  const preserved = new URLSearchParams(preview.preservedSearch);
  preserved.sort();
  current.sort();
  if (preserved.toString() !== current.toString()) return null;
  const origin = previewOriginSchema.safeParse(previous.state).data;
  return { key: previous.key, lineId: origin?.lineDeskPreviewOrigin === preview.lineId ? preview.lineId : null };
}
