import { useLocation, useNavigationType, type Location } from 'react-router';
import { z } from 'zod';
import { usePreviousBrowserEntry } from '../../shared/hooks/browser-entry-history.js';
import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';

export const OWNER_MAP_IMPORT_VIEW = 'owner-map';
export const OWNER_MAP_IMPORT_PATH = `/imports?view=${OWNER_MAP_IMPORT_VIEW}`;

const ownerMapOrigin = z.object({
  sourceKey: z.string(),
  search: z.string(),
  hash: z.string(),
  sourceState: z.record(z.string(), z.unknown()).nullable(),
  picked: z.array(z.string()),
});
const originSchema = z.object({ ownerMapOrigin });
const returnSchema = z.object({ ownerMapPicked: z.array(z.string()) });

export function ownerMapDeparture({ key, search, hash, state }: Location<unknown>, picked: readonly string[]) {
  const sourceState = typeof state === 'object' && state !== null && !Array.isArray(state) ? state : null;
  return { ownerMapOrigin: { sourceKey: key, search, hash, sourceState, picked } };
}

export function ownerMapReturn(state: unknown) {
  const origin = originSchema.safeParse(state).data?.ownerMapOrigin;
  return {
    to: { pathname: '/lines', search: origin?.search ?? '', hash: origin?.hash ?? '' },
    state: origin === undefined ? undefined : {
      ...origin.sourceState,
      ownerMapPicked: origin.picked,
      ...detailReturnState(state, OWNER_MAP_IMPORT_PATH),
    },
    label: '返回跟进中心',
  };
}

export function useOwnerMapReturnSelection(): readonly string[] {
  const { key, state } = useLocation();
  const navigation = useNavigationType();
  const previous = usePreviousBrowserEntry();
  const origin = navigation === 'POP' ? originSchema.safeParse(previous?.state).data?.ownerMapOrigin : undefined;
  if (origin?.sourceKey === key) return origin.picked;
  return returnSchema.safeParse(state).data?.ownerMapPicked ?? [];
}
