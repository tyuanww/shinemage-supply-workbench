export const productSectionLabels = { archive: '档案总览', purchases: '采购', stock: '库存', materials: '组成物料', history: '版本历史' } as const;

export function productSection(params: URLSearchParams) {
  const value = params.get('card');
  return value === 'purchases' || value === 'stock' || value === 'materials' || value === 'history' ? value : 'archive';
}
