import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { savePdfDocument } from './pdfDownloadHelper';

export interface HrSopItem {
  id: string;
  category: string;
  title: string;
  detail: string;
  required: boolean;
}

export interface HrDocumentPayload {
  docNumber: string;
  title: string;
  contractKind: string;
  status: string;
  employeeName: string;
  employeeNik?: string | null;
  employeeNikMasked?: string | null;
  employeePhone?: string | null;
  employeeAddress?: string | null;
  roleTitle: string;
  startDate: string;
  endDate?: string | null;
  baseSalary?: number;
  mealAllowance?: number;
  workHours?: string | null;
  commissionSnapshot?: string | null;
  renderedContractBody: string;
  sopChecklist: HrSopItem[];
  sopAcceptedIds?: string[];
  signatureDataUrl?: string | null;
  signerNameConfirmed?: string | null;
  signedAt?: string | null;
  signedIp?: string | null;
}

export interface HrStoreHeader {
  storeName?: string;
  address?: string;
  phone?: string;
  logoUrl?: string;
  ownerName?: string;
}

const formatDateID = (val?: string | null) => {
  if (!val) return '-';
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
};

const formatRupiah = (n?: number) => `Rp ${Math.round(Number(n || 0)).toLocaleString('id-ID')}`;

const loadImageAsDataUrl = (url?: string): Promise<string> => {
  if (!url) return Promise.resolve('');
  if (url.startsWith('data:image')) return Promise.resolve(url);
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve('');
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = url;
  });
};

export async function generateEmployeeContractSopPDF(
  hrDoc: HrDocumentPayload,
  store: HrStoreHeader
): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const contentWidth = pageWidth - marginX * 2;

  const storeName = (store.storeName || 'MANAJEMEN USAHA').toUpperCase();
  const storeAddress = store.address || '-';
  const storePhone = store.phone || '-';

  // ─── KOP SURAT DINAMIS ──────────────────────────────────────────────────
  let y = 14;
  const logoData = await loadImageAsDataUrl(store.logoUrl);
  let headerTextX = marginX;

  if (logoData) {
    try {
      doc.addImage(logoData, 'PNG', marginX, y - 2, 16, 16);
      headerTextX = marginX + 20;
    } catch {
      headerTextX = marginX;
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(storeName, headerTextX, y + 4);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Alamat: ${storeAddress}`, headerTextX, y + 9.5);
  doc.text(`Telepon / WhatsApp: ${storePhone}`, headerTextX, y + 14);

  // Status badge on top-right
  const isSigned = hrDoc.status === 'SIGNED';
  const badgeText = isSigned
    ? 'TERTANDATANGANI DIGITAL'
    : hrDoc.status === 'REVOKED'
    ? 'DICABUT / BATAL'
    : 'DOKUMEN RESMI HR';
  doc.setFillColor(isSigned ? 16 : 30, isSigned ? 185 : 41, isSigned ? 129 : 59);
  doc.roundedRect(pageWidth - marginX - 46, y - 1, 46, 7, 2, 2, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(badgeText, pageWidth - marginX - 23, y + 3.6, { align: 'center' });

  y += 19;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.7);
  doc.line(marginX, y, pageWidth - marginX, y);
  doc.setLineWidth(0.2);
  doc.line(marginX, y + 1.2, pageWidth - marginX, y + 1.2);
  y += 8;

  // ─── JUDUL DOKUMEN ──────────────────────────────────────────────────────
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text((hrDoc.title || 'SURAT PERJANJIAN KERJA & SOP KARYAWAN').toUpperCase(), pageWidth / 2, y, {
    align: 'center'
  });
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`Nomor Dokumen: ${hrDoc.docNumber}`, pageWidth / 2, y, { align: 'center' });
  y += 6;

  // ─── RINGKASAN IDENTITAS & KOMPENSASI ───────────────────────────────────
  const nikDisplay = hrDoc.employeeNik || hrDoc.employeeNikMasked || '-';
  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2.2, textColor: [30, 41, 59] },
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold' },
    head: [['Ringkasan Data Karyawan & Kompensasi', 'Keterangan']],
    body: [
      ['Nama Karyawan / NIK', `${hrDoc.employeeName}  (NIK: ${nikDisplay})`],
      ['Jabatan / Status Kerja', `${hrDoc.roleTitle}  •  ${hrDoc.contractKind}`],
      ['Masa Berlaku', `${formatDateID(hrDoc.startDate)} s/d ${hrDoc.endDate ? formatDateID(hrDoc.endDate) : 'Berlaku Seterusnya'}`],
      ['Jadwal Kerja', hrDoc.workHours || '-'],
      [
        'Gaji Pokok & Uang Makan',
        `${hrDoc.baseSalary ? formatRupiah(hrDoc.baseSalary) + '/bln' : 'Sesuai kesepakatan'}  |  Uang Makan: ${hrDoc.mealAllowance ? formatRupiah(hrDoc.mealAllowance) + '/bln' : '-'}`
      ],
      ['Skema Komisi / Bagi Hasil', hrDoc.commissionSnapshot || '-']
    ],
    columnStyles: {
      0: { cellWidth: 52, fontStyle: 'bold', fillColor: [248, 250, 252] },
      1: { cellWidth: contentWidth - 52 }
    }
  });

  y = ((doc as any).lastAutoTable?.finalY || y + 40) + 7;

  // ─── ISI PASAL PERJANJIAN KERJA ─────────────────────────────────────────
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(30, 41, 59);

  const paragraphs = String(hrDoc.renderedContractBody || '').split('\n');
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      y += 2.6;
      continue;
    }

    const isHeading = /^(PASAL\s+\d+|SURAT PERJANJIAN)/i.test(trimmed);
    doc.setFont('helvetica', isHeading ? 'bold' : 'normal');
    doc.setFontSize(isHeading ? 9.5 : 9);
    const wrapped = doc.splitTextToSize(trimmed, contentWidth);

    if (y + wrapped.length * 4.4 > pageHeight - 22) {
      doc.addPage();
      y = 18;
    }

    doc.text(wrapped, marginX, y);
    y += wrapped.length * 4.3 + (isHeading ? 1.4 : 0.8);
  }

  // ─── BLOK TANDA TANGAN ──────────────────────────────────────────────────
  if (y + 48 > pageHeight - 16) {
    doc.addPage();
    y = 22;
  } else {
    y += 8;
  }

  const colLeftX = marginX;
  const colRightX = pageWidth / 2 + 8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('PIHAK PERTAMA (Manajemen / Pemilik),', colLeftX, y);
  doc.text('PIHAK KEDUA (Karyawan),', colRightX, y);

  if (isSigned && hrDoc.signatureDataUrl) {
    try {
      doc.addImage(hrDoc.signatureDataUrl, 'PNG', colRightX, y + 4, 48, 20);
    } catch {}
    doc.setFontSize(7.2);
    doc.setTextColor(16, 125, 85);
    doc.text(
      `Ditandatangani digital: ${formatDateID(hrDoc.signedAt)}${hrDoc.signedIp ? ` • IP ${hrDoc.signedIp}` : ''}`,
      colRightX,
      y + 26.5
    );
  } else {
    // Kotak Materai Rp 10.000 untuk cetak fisik
    doc.setDrawColor(148, 163, 184);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.rect(colRightX + 2, y + 6, 24, 15);
    doc.setLineDashPattern([], 0);
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text('Materai', colRightX + 14, y + 12.5, { align: 'center' });
    doc.text('Rp 10.000', colRightX + 14, y + 16.5, { align: 'center' });
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`( ${store.ownerName || 'Pemilik / Manajemen'} )`, colLeftX, y + 34);
  doc.text(`( ${hrDoc.signerNameConfirmed || hrDoc.employeeName} )`, colRightX, y + 34);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(storeName, colLeftX, y + 38.5);
  doc.text(hrDoc.roleTitle, colRightX, y + 38.5);

  // ─── HALAMAN LAMPIRAN: SOP JABATAN & TATA TERTIB ────────────────────────
  const checklist = Array.isArray(hrDoc.sopChecklist) ? hrDoc.sopChecklist : [];
  if (checklist.length > 0) {
    doc.addPage();
    let sy = 16;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text('LAMPIRAN: STANDAR OPERASIONAL PROSEDUR (SOP) & TATA TERTIB', pageWidth / 2, sy, {
      align: 'center'
    });
    sy += 5.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Merupakan bagian tidak terpisahkan dari ${hrDoc.docNumber} • Karyawan: ${hrDoc.employeeName} (${hrDoc.roleTitle})`,
      pageWidth / 2,
      sy,
      { align: 'center' }
    );
    sy += 7;

    const acceptedSet = new Set(hrDoc.sopAcceptedIds || []);

    autoTable(doc, {
      startY: sy,
      margin: { left: marginX, right: marginX },
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 2.8, valign: 'top', textColor: [30, 41, 59] },
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold' },
      head: [['No', 'Kategori', 'Poin SOP & Ketentuan Kerja', 'Status']],
      body: checklist.map((item, idx) => [
        String(idx + 1),
        item.category || 'Umum',
        `${item.title}\n${item.detail}`,
        isSigned && acceptedSet.has(item.id) ? '[✓] Disetujui' : '[   ] Paraf'
      ]),
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 28, fontStyle: 'bold' },
        2: { cellWidth: contentWidth - 62 },
        3: { cellWidth: 24, halign: 'center', fontStyle: 'bold' }
      }
    });

    const finalSopY = ((doc as any).lastAutoTable?.finalY || sy + 50) + 10;
    if (finalSopY < pageHeight - 25) {
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(
        isSigned
          ? `Seluruh poin SOP di atas telah dibaca dan disetujui secara digital oleh ${hrDoc.signerNameConfirmed || hrDoc.employeeName} pada ${formatDateID(hrDoc.signedAt)}.`
          : 'Saya menyatakan telah membaca, memahami, dan bersedia mematuhi seluruh poin SOP di atas.',
        marginX,
        finalSopY
      );
    }
  }

  // Footer page numbers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `${storeName} • ${hrDoc.docNumber} • Halaman ${p} dari ${totalPages}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
  }

  const safeFile = `${hrDoc.docNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}_${hrDoc.employeeName.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  await savePdfDocument(doc, safeFile);
}
