import { useLocation, useNavigationType, type Location } from 'react-router';
import { z } from 'zod';
import { usePreviousBrowserEntry } from '../../shared/hooks/browser-entry-history.js';
import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';
import { OWNER_MAP_IMPORT_VIEW } from './owner-map-return.js';

export const CONFIRMED_ARRIVAL_IMPORT_VIEW = 'confirmed-arrival';
export const CONFIRMED_ARRIVAL_IMPORT_PATH = `/imports?view=${CONFIRMED_ARRIVAL_IMPORT_VIEW}`;
export const YINONG_IMPORT_VIEW = 'yinong-factory';
export const YINONG_IMPORT_PATH = `/imports?view=${YINONG_IMPORT_VIEW}`;
export const YINONG_FACTORY_NAME = '宜侬';

const dedicatedImports = {
  bom: {
    template: 'bom-v1',
    title: '导入 BOM',
    hint: '一个 BOM 文件可以包含多个成品。解析后按成品核对明细。',
    detected: '已识别 BOM 表头',
    invalid: '请上传包含 BOM 表头的 CSV 或 XLSX。',
  },
  [OWNER_MAP_IMPORT_VIEW]: {
    template: 'owner-map-v1',
    title: '导入负责人映射',
    hint: '请在第一张工作表填写「采购订单号」和「负责人」。解析后核对待分派的订单行。',
    detected: '已识别负责人映射表头',
    invalid: '请上传包含负责人映射表头的 CSV 或 XLSX。',
  },
  [CONFIRMED_ARRIVAL_IMPORT_VIEW]: {
    template: 'batch-confirmed-arrival-v1',
    title: '回填确认日',
    hint: '上传从跟进中心导出的确认日表。填写确认日后保留原表的批次标识，再上传核对待更新批次。',
    detected: '已识别采购确认到货日表头',
    invalid: '未识别到确认日表头。请换成跟进中心导出的确认日表。',
  },
  [YINONG_IMPORT_VIEW]: {
    template: 'factory-progress-v1',
    title: `导入${YINONG_FACTORY_NAME}厂报`,
    hint: '上传宜侬进度表，解析后核对厂报覆盖范围和订单关联。',
    detected: '已识别代工厂进度表头',
    invalid: '未识别到代工厂进度表头。请更换文件或下载空白模板。',
  },
} as const;

export type DedicatedImport = (typeof dedicatedImports)[keyof typeof dedicatedImports];
export const ownerMapImport = dedicatedImports[OWNER_MAP_IMPORT_VIEW];

export function dedicatedImportOf(view: string | null): DedicatedImport | null {
  const key = view ?? '';
  switch (key) {
    case 'bom':
    case OWNER_MAP_IMPORT_VIEW:
    case CONFIRMED_ARRIVAL_IMPORT_VIEW:
    case YINONG_IMPORT_VIEW:
      return dedicatedImports[key];
    default:
      return null;
  }
}

const arrivalOrigin = z.object({
  sourceKey: z.string(),
  search: z.string(),
  hash: z.string(),
  sourceState: z.record(z.string(), z.unknown()).nullable(),
  picked: z.array(z.string()),
});
const departureSchema = z.object({ confirmedArrivalOrigin: arrivalOrigin });
const returnSchema = z.object({ confirmedArrivalPicked: z.array(z.string()) });

export function confirmedArrivalDeparture({ key, search, hash, state }: Location<unknown>, picked: readonly string[]) {
  const sourceState = typeof state === 'object' && state !== null && !Array.isArray(state) ? state : null;
  return { confirmedArrivalOrigin: { sourceKey: key, search, hash, sourceState, picked } };
}

export function confirmedArrivalReturn(state: unknown) {
  const origin = departureSchema.safeParse(state).data?.confirmedArrivalOrigin;
  return {
    to: { pathname: '/lines', search: origin?.search ?? '', hash: origin?.hash ?? '' },
    state: origin === undefined ? undefined : {
      ...origin.sourceState,
      confirmedArrivalPicked: origin.picked,
      ...detailReturnState(state, CONFIRMED_ARRIVAL_IMPORT_PATH),
    },
    label: '返回跟进中心',
  };
}

export function useConfirmedArrivalReturnSelection(): readonly string[] | undefined {
  const { key, state } = useLocation();
  const navigation = useNavigationType();
  const previous = usePreviousBrowserEntry();
  const origin = navigation === 'POP' ? departureSchema.safeParse(previous?.state).data?.confirmedArrivalOrigin : undefined;
  if (origin?.sourceKey === key) return origin.picked;
  return returnSchema.safeParse(state).data?.confirmedArrivalPicked;
}
