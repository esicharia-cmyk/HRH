import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import { formatDateDDMMYYYY } from './format';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function exportToExcel(
  filename: string,
  sheetName: string,
  columns: Array<{ header: string; key: string; width?: number }>,
  rows: Array<Record<string, unknown>>
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Haria L G Rotary Hospital - HAM-GPMS';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName.slice(0, 31));

  ws.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width || 22,
  }));

  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F2342' },
  };

  for (const r of rows) {
    ws.addRow(r);
  }

  const buffer = await wb.xlsx.writeBuffer();
  triggerDownload(
    new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`
  );
}

export async function parseExcelFile(file: File): Promise<Array<Record<string, unknown>>> {
  const wb = new ExcelJS.Workbook();
  const buffer = await file.arrayBuffer();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];

  const headers: string[] = [];
  const rows: Array<Record<string, unknown>> = [];

  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      row.eachCell((cell, colNumber) => {
        headers[colNumber] = String(cell.value || '').trim();
      });
    } else {
      const obj: Record<string, unknown> = {};
      let hasData = false;
      row.eachCell((cell, colNumber) => {
        const key = headers[colNumber];
        if (key) {
          obj[key] = cell.value;
          if (cell.value !== null && cell.value !== undefined && String(cell.value).trim() !== '') {
            hasData = true;
          }
        }
      });
      if (hasData) rows.push(obj);
    }
  });

  return rows;
}

export function exportToCSV(
  filename: string,
  headers: Array<{ header: string; key: string }>,
  rows: Array<Record<string, unknown>>
): void {
  const escape = (val: unknown) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map((h) => escape(h.header)).join(','),
    ...rows.map((r) => headers.map((h) => escape(r[h.key])).join(',')),
  ];
  triggerDownload(
    new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' }),
    filename.endsWith('.csv') ? filename : `${filename}.csv`
  );
}

const HOSPITAL_LOGO_URL = '/assets/aistudio/images__1__8fb03729.jfif';
let cachedLogoPngDataUrl: string | null = null;

async function loadHospitalLogoDataUrl(): Promise<string | null> {
  if (cachedLogoPngDataUrl) return cachedLogoPngDataUrl;
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const dataUrl = await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || 200;
          canvas.height = img.naturalHeight || 200;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = HOSPITAL_LOGO_URL;
    });
    if (dataUrl) cachedLogoPngDataUrl = dataUrl;
    return dataUrl;
  } catch {
    return null;
  }
}

export async function exportTableToPDF(
  filename: string,
  title: string,
  subtitle: string,
  columns: Array<{ header: string; key: string }>,
  rows: Array<Record<string, unknown>>
): Promise<void> {
  const logoDataUrl = await loadHospitalLogoDataUrl();
  const doc = new jsPDF({ orientation: columns.length > 6 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  doc.setFillColor(15, 35, 66);
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 64, 'F');

  const textStartX = logoDataUrl ? 84 : 32;
  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(28, 12, 44, 40, 4, 4, 'F');
    doc.addImage(logoDataUrl, 'PNG', 30, 14, 40, 36);
  }

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.text('HARIA L G ROTARY HOSPITAL — HAM-GPMS', textStartX, 26);
  doc.setFontSize(10);
  doc.text(`${title}   |   ${subtitle}   |   Generated: ${formatDateDDMMYYYY(new Date().toISOString())}`, textStartX, 46);

  autoTable(doc, {
    startY: 80,
    head: [columns.map((c) => c.header)],
    body: rows.map((r) => columns.map((c) => String(r[c.key] ?? '—'))),
    styles: { fontSize: 8, cellPadding: 5 },
    headStyles: { fillColor: [13, 148, 136], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [244, 246, 249] },
  });

  doc.save(filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}

export async function generateGatePassPDF(params: {
  type: 'OUTWARD' | 'INWARD';
  passNumber: string;
  date: string;
  department: string;
  counterparty: string;
  purposeOrType: string;
  challan?: string | null;
  vehicle?: string | null;
  driver?: string | null;
  status: string;
  authorizedBy?: string | null;
  verifiedBy?: string | null;
  remarks?: string | null;
  items: Array<{
    name: string;
    serial?: string | null;
    qty1: number;
    qty2?: number;
    condition?: string | null;
    classification?: 'returnable' | 'non_returnable' | string | null;
    expectedReturn?: string | null;
  }>;
}): Promise<void> {
  const logoDataUrl = await loadHospitalLogoDataUrl();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Header band
  doc.setFillColor(15, 35, 66);
  doc.rect(0, 0, pageWidth, 82, 'F');
  const textStartX = logoDataUrl ? 96 : 36;
  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(32, 14, 52, 52, 4, 4, 'F');
    doc.addImage(logoDataUrl, 'PNG', 34, 16, 48, 48);
  }
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.text('HARIA L G ROTARY HOSPITAL', textStartX, 30);
  doc.setFontSize(10);
  doc.text('GIDC Industrial Area, Vapi, Gujarat · Hospital Asset & Gate Pass Management (HAM-GPMS)', textStartX, 48);
  doc.setFontSize(12);
  doc.setTextColor(94, 234, 212);
  doc.text(`${params.type} GATE PASS — ${params.passNumber}`, textStartX, 68);

  // QR Code on top right
  const qrDataUrl = await QRCode.toDataURL(
    JSON.stringify({ hospital: 'HLGRH', type: params.type, pass: params.passNumber, date: params.date }),
    { width: 90, margin: 1 }
  );
  doc.addImage(qrDataUrl, 'PNG', pageWidth - 104, 14, 68, 68);

  doc.setTextColor(15, 35, 66);
  doc.setFontSize(10);
  let y = 108;
  const meta: Array<[string, string, string, string]> = [
    ['Gate Pass No:', params.passNumber, 'Date:', formatDateDDMMYYYY(params.date)],
    ['Department:', params.department, params.type === 'OUTWARD' ? 'Purpose:' : 'Inward Type:', params.purposeOrType],
    ['Vendor / Destination:', params.counterparty, 'Challan No:', params.challan || '—'],
    ['Vehicle No:', params.vehicle || '—', 'Driver Name:', params.driver || '—'],
    ['Status:', params.status, 'Security Verified By:', params.verifiedBy || 'Pending Gate Verification'],
  ];

  for (const [l1, v1, l2, v2] of meta) {
    doc.setFont('helvetica', 'bold');
    doc.text(l1, 36, y);
    doc.setFont('helvetica', 'normal');
    doc.text(v1, 138, y);
    doc.setFont('helvetica', 'bold');
    doc.text(l2, 315, y);
    doc.setFont('helvetica', 'normal');
    doc.text(v2, 425, y);
    y += 18;
  }

  autoTable(doc, {
    startY: y + 10,
    head: [
      params.type === 'OUTWARD'
        ? ['#', 'Asset / Equipment', 'Classification', 'Serial No', 'Out Qty', 'Ret Qty', 'Expected Return', 'Condition']
        : ['#', 'Asset / Equipment', 'Serial Number', 'Received Qty', 'Accepted Qty', 'Condition'],
    ],
    body: params.items.map((it, idx) =>
      params.type === 'OUTWARD'
        ? [
            String(idx + 1),
            it.name,
            it.classification === 'non_returnable' ? 'Non-Returnable' : 'Returnable',
            it.serial || '—',
            String(it.qty1),
            it.classification === 'non_returnable' ? 'N/A' : String(it.qty2 ?? 0),
            it.classification === 'non_returnable'
              ? 'Not Applicable'
              : it.expectedReturn
                ? formatDateDDMMYYYY(it.expectedReturn)
                : '—',
            it.condition || 'Good',
          ]
        : [String(idx + 1), it.name, it.serial || '—', String(it.qty1), String(it.qty2 ?? 0), it.condition || 'Good']
    ),
    headStyles: { fillColor: [13, 148, 136], textColor: 255 },
    styles: { fontSize: 8.5, cellPadding: 5 },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || y + 100;
  doc.setFontSize(9);
  doc.text(`Remarks: ${params.remarks || 'None'}`, 36, finalY + 26);

  const sigY = Math.min(finalY + 95, 760);
  doc.line(36, sigY, 180, sigY);
  doc.line(225, sigY, 370, sigY);
  doc.line(415, sigY, 558, sigY);
  doc.text('Requested / Received By', 36, sigY + 14);
  doc.text(`Authorized By: ${params.authorizedBy || 'Pending'}`, 225, sigY + 14);
  doc.text('Security Gate Signature', 415, sigY + 14);

  doc.save(`${params.passNumber.replace(/\//g, '-')}.pdf`);
}
