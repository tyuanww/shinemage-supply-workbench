import { OWNER_MAP_IMPORT_VIEW } from './owner-map-return.js';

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
} as const;

export type DedicatedImport = (typeof dedicatedImports)[keyof typeof dedicatedImports];
export const ownerMapImport = dedicatedImports[OWNER_MAP_IMPORT_VIEW];

export function dedicatedImportOf(view: string | null): DedicatedImport | null {
  if (view === 'bom' || view === OWNER_MAP_IMPORT_VIEW) return dedicatedImports[view];
  return null;
}
