import type { ProcurementStore } from '@sw/contracts';

export const storeLabels = {
  all: '全部店铺',
  dafuyan: '达肤妍',
  yiling: '译龄',
  unassigned: '未分店铺',
} satisfies Record<ProcurementStore, string>;
