import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import * as XLSX from 'xlsx';
import { writeXlsx } from '../../workbook/write.js';
import { ARCHIVE, ARCHIVE_COLUMNS, BARCODE, BOM, MATERIAL_COLUMNS, PART_BARCODE } from './columns.js';

export function generateProductWorkbookTemplate(): Uint8Array {
  const workbook = XLSX.utils.book_new();
  const columnsBySheet = [
    addTemplateSheet(workbook, { name: ARCHIVE, columns: ARCHIVE_COLUMNS }),
    addTemplateSheet(workbook, { name: BOM, columns: MATERIAL_COLUMNS }),
  ];
  return formatBarcodeColumns(writeXlsx(workbook), columnsBySheet);
}

function addTemplateSheet(workbook: XLSX.WorkBook, { name, columns }: { readonly name: string; readonly columns: readonly string[] }): ReadonlySet<number> {
  const sheet = XLSX.utils.aoa_to_sheet([[...columns]]);
  sheet['!cols'] = columns.map((label) => ({ wch: Math.max(20, label.length * 2 + 2) }));
  const barcodeColumns = new Set<number>();
  for (const [index, label] of columns.entries()) {
    if (label === BARCODE || label === PART_BARCODE) barcodeColumns.add(index + 1);
  }
  XLSX.utils.book_append_sheet(workbook, sheet, name);
  return barcodeColumns;
}

function formatBarcodeColumns(bytes: Uint8Array, columnsBySheet: readonly ReadonlySet<number>[]): Uint8Array {
  const files = unzipSync(bytes);
  const stylesPath = 'xl/styles.xml';
  const styles = files[stylesPath] === undefined ? '' : strFromU8(files[stylesPath]);
  const cellStyles = /<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/u.exec(styles);
  if (cellStyles === null) throw new Error('工作簿没有生成单元格样式');
  const [original, count, entries] = cellStyles;
  const textStyle = Number(count);
  // Use Excel's built-in text format independently of SheetJS's shared format table.
  const textFormat = '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>';
  files[stylesPath] = strToU8(styles.replace(original, `<cellXfs count="${textStyle + 1}">${entries}${textFormat}</cellXfs>`));
  for (const [index, columns] of columnsBySheet.entries()) {
    const path = `xl/worksheets/sheet${index + 1}.xml`;
    const xml = files[path];
    if (xml === undefined) throw new Error('工作簿没有生成业务工作表');
    files[path] = strToU8(strFromU8(xml).replace(/<col\b[^>]*\bmin="(\d+)"[^>]*\/>/gu, (tag, column: string) =>
      columns.has(Number(column)) ? `${tag.slice(0, -2)} style="${textStyle}"/>` : tag));
  }
  return zipSync(files);
}
