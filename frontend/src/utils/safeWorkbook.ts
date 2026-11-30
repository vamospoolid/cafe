import ExcelJS from 'exceljs';

export interface WorksheetAoaSpec {
  name: string;
  rows: any[][];
  minWidth?: number;
}

function sanitizeSheetName(name: string): string {
  // Excel membatasi nama sheet maks 31 karakter dan melarang : \ / ? * [ ]
  const cleaned = String(name || 'Sheet1').replace(/[:\\/?*[\]]/g, ' ').trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

export async function exportAoaSheetsToXlsx(sheets: WorksheetAoaSpec[], filename: string): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CodePOS';
  workbook.created = new Date();

  for (const sheetSpec of sheets) {
    const ws = workbook.addWorksheet(sanitizeSheetName(sheetSpec.name));
    const minWidth = sheetSpec.minWidth ?? 12;
    const colWidths: number[] = [];

    for (const row of sheetSpec.rows || []) {
      ws.addRow(row);
      row.forEach((val, colIdx) => {
        const len = val !== null && val !== undefined ? String(val).length : 0;
        colWidths[colIdx] = Math.max(colWidths[colIdx] || minWidth, Math.min(len + 3, 50));
      });
    }

    if (colWidths.length > 0) {
      ws.columns = colWidths.map((width) => ({ width }));
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}

export async function exportJsonRowsToXlsx(
  sheetName: string,
  rows: Record<string, any>[],
  filename: string
): Promise<void> {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0) {
    await exportAoaSheetsToXlsx([{ name: sheetName, rows: [['Tidak ada data']] }], filename);
    return;
  }
  const headers = Object.keys(safeRows[0]);
  const aoa: any[][] = [headers, ...safeRows.map((row) => headers.map((h) => row[h] ?? ''))];
  await exportAoaSheetsToXlsx([{ name: sheetName, rows: aoa }], filename);
}
