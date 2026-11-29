export function feishuButton(configured: boolean): { readonly disabled: boolean; readonly hint: string } {
  if (configured) return { disabled: false, hint: '' };
  return { disabled: true, hint: '没配置飞书应用' };
}

export function printStyle(): string {
  return `@page { size: A4 landscape; margin: 12mm; }
    @media print {
      html:has(.report-print), body:has(.report-print) { background: white; color-scheme: light; }
      .report-print { max-inline-size: none; min-block-size: 0; padding: 0; }
      .report-print :is(h1, h2, h3) { break-after: avoid; }
      .report-print tr:not(.ant-table-expanded-row) { break-inside: avoid; }
      .report-print thead { display: table-header-group; }
    }`;
}
