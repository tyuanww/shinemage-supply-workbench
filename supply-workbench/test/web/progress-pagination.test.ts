import { describe, expect, it } from 'vitest';
import { progressPagination, withProgressPagination, resetProgressPagination } from '../../apps/web/src/pages/progress/store-query.js';

describe('当前进度回查', () => {
  it('从地址恢复页码和每页条数', () => {
    expect(progressPagination(new URLSearchParams('store=dafuyan&drill=overdue&page=2&pageSize=20')))
      .toEqual({ page: 2, pageSize: 20 });
    expect(progressPagination(new URLSearchParams('page=-2&pageSize=999'))).toEqual({ page: 1, pageSize: 50 });
  });

  it('按店铺交付默认每页 20 行，已有 50、100 行地址仍可回读', () => {
    expect(progressPagination(new URLSearchParams('lens=delivery'), 'daily-delivery')).toEqual({ page: 1, pageSize: 20 });
    expect(progressPagination(new URLSearchParams('lens=delivery&pageSize=999'), 'daily-delivery')).toEqual({ page: 1, pageSize: 20 });
    for (const pageSize of [50, 100]) {
      const source = new URLSearchParams(`lens=delivery&store=dafuyan&drill=overdue&page=2&pageSize=${pageSize}&openLine=line-51`);
      expect(progressPagination(source, 'daily-delivery')).toEqual({ page: 2, pageSize });
      const next = withProgressPagination(source, { page: 3, pageSize, view: 'daily-delivery' });
      expect(Object.fromEntries(next)).toEqual({ lens: 'delivery', store: 'dafuyan', drill: 'overdue', page: '3', pageSize: String(pageSize) });
      expect(Object.fromEntries(withProgressPagination(source, { page: 1, pageSize: 20, view: 'daily-delivery' })))
        .toEqual({ lens: 'delivery', store: 'dafuyan', drill: 'overdue' });
    }
  });

  it('首页交期风险保留无每页条数参数的 50 行地址', () => {
    const source = new URLSearchParams('lens=delivery&store=dafuyan&riskDate=2026-12-01&riskLine=line-51');
    const next = withProgressPagination(source, { page: 2, pageSize: 50 });
    expect(Object.fromEntries(next)).toEqual({ lens: 'delivery', store: 'dafuyan', riskDate: '2026-12-01', riskLine: 'line-51', page: '2' });
    expect(progressPagination(next)).toEqual({ page: 2, pageSize: 50 });
  });

  it('旧交付定位地址恢复原来的 50 行页，新 20 行翻页明确记录页大小', () => {
    for (const query of ['page=2', 'openLine=line-35', 'focusLine=line-35']) {
      expect(progressPagination(new URLSearchParams(query), 'daily-delivery').pageSize).toBe(50);
    }
    const next = withProgressPagination(new URLSearchParams('lens=delivery'), { page: 2, pageSize: 20, view: 'daily-delivery' });
    expect(Object.fromEntries(next)).toEqual({ lens: 'delivery', page: '2', pageSize: '20' });
    expect(progressPagination(next, 'daily-delivery')).toEqual({ page: 2, pageSize: 20 });
  });

  it('翻页保留原筛选并移除旧定位，切换查询时回到第一页', () => {
    const params = new URLSearchParams('store=dafuyan&oa=OA-11&drill=overdue&focusLine=line-51');
    const next = withProgressPagination(params, { page: 2, pageSize: 100 });
    expect(Object.fromEntries(next)).toEqual({ store: 'dafuyan', oa: 'OA-11', drill: 'overdue', page: '2', pageSize: '100' });
    expect(Object.fromEntries(resetProgressPagination(next))).toEqual({ store: 'dafuyan', oa: 'OA-11', drill: 'overdue', pageSize: '100' });
  });
});
