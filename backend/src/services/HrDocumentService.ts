import crypto from 'crypto';
import prisma from '../db';

export interface SopChecklistItem {
  id: string;
  category: string;
  title: string;
  detail: string;
  required: boolean;
}

export interface DefaultHrTemplateSeed {
  vertical: string;
  roleCode: string;
  docType: 'CONTRACT_SOP' | 'SOP_ONLY' | 'WARNING_LETTER';
  name: string;
  defaultWorkHours: string;
  contractBody: string;
  sopChecklist: SopChecklistItem[];
}

export interface ContractRenderVars {
  docNumber: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  ownerName: string;
  employeeName: string;
  employeeNik: string;
  employeePhone: string;
  employeeAddress: string;
  roleTitle: string;
  contractKindLabel: string;
  startDateLabel: string;
  endDateLabel: string;
  baseSalaryLabel: string;
  mealAllowanceLabel: string;
  commissionScheme: string;
  workHours: string;
  issuedDateLabel: string;
}

const BENGKEL_MEKANIK_CONTRACT = `SURAT PERJANJIAN KERJA & PENGANGKATAN KARYAWAN
Nomor: {{docNumber}}

Pada hari ini, tanggal {{issuedDateLabel}}, kami yang bertanda tangan di bawah ini:

1. PIHAK PERTAMA (Pemberi Kerja):
   Nama Usaha : {{storeName}}
   Perwakilan : {{ownerName}} (Pemilik / Manajemen)
   Alamat     : {{storeAddress}}
   Telepon    : {{storePhone}}

2. PIHAK KEDUA (Karyawan):
   Nama Lengkap : {{employeeName}}
   NIK / KTP    : {{employeeNik}}
   Jabatan      : {{roleTitle}}
   No. Telepon  : {{employeePhone}}
   Alamat       : {{employeeAddress}}

Kedua belah pihak sepakat mengikatkan diri dalam perjanjian kerja dengan ketentuan sebagai berikut:

PASAL 1 — STATUS & MASA KERJA
Pihak Kedua bekerja pada Pihak Pertama dengan status {{contractKindLabel}} terhitung mulai tanggal {{startDateLabel}} {{endDateLabel}}, dengan jam kerja operasional {{workHours}}.

PASAL 2 — KOMPENSASI, UANG MAKAN & KOMISI MEKANIK
1. Gaji Pokok / Upah : {{baseSalaryLabel}}
2. Tunjangan / Uang Makan : {{mealAllowanceLabel}}
3. Skema Komisi / Bagi Hasil : {{commissionScheme}}
4. Pembayaran gaji dan pencairan komisi dilakukan secara transparan sesuai catatan sistem kasir/SPK bengkel.

PASAL 3 — KEWAJIBAN OPERASIONAL & ABSENSI
1. Pihak Kedua wajib melakukan absensi masuk dan pulang melalui sistem aplikasi sesuai lokasi bengkel.
2. Setiap pengerjaan kendaraan WAJIB mengacu pada Surat Perintah Kerja (SPK) yang terdaftar di sistem.
3. Pihak Kedua dilarang keras mengambil, menukar, atau memasang suku cadang gudang tanpa dicatat pada SPK resmi.
4. Pihak Kedua wajib menjaga peralatan pit/bengkel serta menanggung penggantian apabila terjadi kehilangan akibat kelalaian pribadi yang terbukti.

PASAL 4 — GARANSI PEKERJAAN, KASBON & KERAHASIAAN
1. Pekerjaan servis wajib melewati pengecekan keselamatan sebelum diserahkan kepada pelanggan; kesalahan pemasangan akibat kelalaian menjadi tanggung jawab perbaikan ulang tanpa komisi ganda.
2. Segala bentuk kasbon/pinjaman karyawan tercatat di sistem dan dipotong sesuai kesepakatan saat penggajian.
3. Pihak Kedua dilarang mengalihkan pelanggan bengkel untuk transaksi pribadi di luar sistem maupun membocorkan data harga beli (HPP) serta daftar pelanggan bengkel.

PASAL 5 — PENUTUP & KEPATUHAN SOP
Lampiran Standar Operasional Prosedur (SOP) Jabatan merupakan bagian tidak terpisahkan dari perjanjian ini. Pelanggaran terhadap pasal maupun SOP dapat dikenakan sanksi mulai dari teguran, Surat Peringatan (SP), hingga pemutusan hubungan kerja.`;

const BENGKEL_KASIR_CONTRACT = `SURAT PERJANJIAN KERJA & PENGANGKATAN KARYAWAN
Nomor: {{docNumber}}

Pada hari ini, tanggal {{issuedDateLabel}}, kami yang bertanda tangan di bawah ini:

1. PIHAK PERTAMA (Pemberi Kerja):
   Nama Usaha : {{storeName}}
   Perwakilan : {{ownerName}} (Pemilik / Manajemen)
   Alamat     : {{storeAddress}}
   Telepon    : {{storePhone}}

2. PIHAK KEDUA (Karyawan):
   Nama Lengkap : {{employeeName}}
   NIK / KTP    : {{employeeNik}}
   Jabatan      : {{roleTitle}}
   No. Telepon  : {{employeePhone}}
   Alamat       : {{employeeAddress}}

Kedua belah pihak sepakat mengikatkan diri dalam perjanjian kerja dengan ketentuan sebagai berikut:

PASAL 1 — STATUS & MASA KERJA
Pihak Kedua bekerja pada Pihak Pertama dengan status {{contractKindLabel}} mulai tanggal {{startDateLabel}} {{endDateLabel}}, dengan jam kerja {{workHours}}.

PASAL 2 — KOMPENSASI & TUNJANGAN
1. Gaji Pokok / Upah : {{baseSalaryLabel}}
2. Tunjangan / Uang Makan : {{mealAllowanceLabel}}
3. Skema Insentif / Bonus : {{commissionScheme}}

PASAL 3 — TANGGUNG JAWAB KASIR, SPK & Z-REPORT
1. Pihak Kedua wajib membuka dan menutup shift kasir (Z-Report) secara jujur setiap hari kerja.
2. Seluruh transaksi jasa, sparepart, pembayaran Tunai, QRIS, Transfer, maupun Piutang WAJIB diinput ke sistem kasir CodeNusa.
3. Pihak Kedua bertanggung jawab atas keutuhan uang tunai di laci kasir sesuai catatan sistem; selisih kas akibat kelalaian wajib dipertanggungjawabkan sesuai aturan bengkel.
4. Pihak Kedua dilarang memberikan diskon manual, mengubah harga tier di luar ketentuan, atau membatalkan/void transaksi tanpa persetujuan Manajemen/Pemilik.

PASAL 4 — PELAYANAN, KERAHASIAAN & KEPATUHAN SOP
1. Pihak Kedua wajib mencatat plat nomor, keluhan kendaraan, dan nomor WhatsApp aktif pelanggan untuk pengiriman nota digital serta pengingat servis rutin.
2. Pihak Kedua wajib menjaga kerahasiaan akun login/PIN pribadi, data pelanggan, dan informasi keuangan bengkel.
3. Lampiran SOP Jabatan merupakan bagian yang tidak terpisahkan dari perjanjian kerja ini.`;

const UNIVERSAL_STAFF_CONTRACT = `SURAT PERJANJIAN KERJA & PENGANGKATAN KARYAWAN
Nomor: {{docNumber}}

Pada hari ini, tanggal {{issuedDateLabel}}, kami yang bertanda tangan di bawah ini:

1. PIHAK PERTAMA (Pemberi Kerja):
   Nama Usaha : {{storeName}}
   Perwakilan : {{ownerName}} (Pemilik / Manajemen)
   Alamat     : {{storeAddress}}
   Telepon    : {{storePhone}}

2. PIHAK KEDUA (Karyawan):
   Nama Lengkap : {{employeeName}}
   NIK / KTP    : {{employeeNik}}
   Jabatan      : {{roleTitle}}
   No. Telepon  : {{employeePhone}}
   Alamat       : {{employeeAddress}}

Kedua belah pihak sepakat untuk mengikatkan diri dalam perjanjian kerja sebagai berikut:

PASAL 1 — STATUS & MASA KERJA
Pihak Kedua diterima bekerja dengan status {{contractKindLabel}} mulai tanggal {{startDateLabel}} {{endDateLabel}}, pada jadwal operasional {{workHours}}.

PASAL 2 — KOMPENSASI & INSENTIF
1. Gaji Pokok / Upah : {{baseSalaryLabel}}
2. Tunjangan / Uang Makan : {{mealAllowanceLabel}}
3. Skema Komisi / Insentif : {{commissionScheme}}

PASAL 3 — DISIPLIN, KEJUJURAN & TANGGUNG JAWAB
1. Pihak Kedua wajib melakukan absensi tepat waktu serta menjalankan tugas sesuai SOP jabatan.
2. Seluruh transaksi, penggunaan stok/bahan, dan aliran kas wajib dicatat secara jujur melalui sistem POS.
3. Pihak Kedua wajib menjaga kerahasiaan akun/PIN kasir, resep/harga pokok, serta data pelanggan usaha.
4. Segala bentuk kasbon tercatat resmi di sistem dan dipotong sesuai kesepakatan saat penggajian.

PASAL 4 — PENUTUP
Lampiran SOP Jabatan & Tata Tertib merupakan bagian yang tidak terpisahkan dari perjanjian ini dan wajib dipatuhi sejak hari pertama kerja.`;

export const DEFAULT_HR_TEMPLATES_BY_VERTICAL: Record<string, DefaultHrTemplateSeed[]> = {
  BENGKEL: [
    {
      vertical: 'BENGKEL',
      roleCode: 'MEKANIK',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Mekanik Bengkel',
      defaultWorkHours: 'Senin – Sabtu, 08:00 – 17:00 WIB',
      contractBody: BENGKEL_MEKANIK_CONTRACT,
      sopChecklist: [
        {
          id: 'bkl-mek-1',
          category: 'Kedisiplinan',
          title: 'Absensi GPS & Kesiapan Pit',
          detail: 'Wajib hadir 10 menit sebelum jam buka, absen selfie/GPS di aplikasi, dan memastikan peralatan pit bersih serta lengkap.',
          required: true
        },
        {
          id: 'bkl-mek-2',
          category: 'Alur SPK',
          title: 'Kerjakan Sesuai SPK Digital',
          detail: 'Hanya mengerjakan jasa & keluhan yang tercatat pada SPK. Jika ditemukan kerusakan tambahan, wajib konfirmasi ke SA/Kasir dan pelanggan sebelum dikerjakan.',
          required: true
        },
        {
          id: 'bkl-mek-3',
          category: 'Sparepart',
          title: 'Larangan Ambil Sparepart Tanpa SPK',
          detail: 'Setiap pengambilan oli/suku cadang dari rak gudang wajib diinput ke SPK oleh kasir/gudang. Dilarang menukar atau membawa sparepart di luar catatan sistem.',
          required: true
        },
        {
          id: 'bkl-mek-4',
          category: 'Kualitas & Keselamatan',
          title: 'Cek Akhir & Update Status Selesai',
          detail: 'Wajib memeriksa kekencangan baut, rem, dan kebersihan bodi motor/mobil sebelum menekan tombol "Selesai" di HP agar notifikasi WA terkirim akurat ke pelanggan.',
          required: true
        },
        {
          id: 'bkl-mek-5',
          category: 'Etika & Integritas',
          title: 'Larangan Transaksi Pribadi (Luar Nota)',
          detail: 'Dilarang menerima pembayaran langsung dari pelanggan di luar kasir atau menawarkan jasa perbaikan pribadi kepada pelanggan bengkel.',
          required: true
        }
      ]
    },
    {
      vertical: 'BENGKEL',
      roleCode: 'CASHIER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Kasir / Service Advisor',
      defaultWorkHours: 'Senin – Sabtu, 08:00 – 17:00 WIB',
      contractBody: BENGKEL_KASIR_CONTRACT,
      sopChecklist: [
        {
          id: 'bkl-ksr-1',
          category: 'Shift & Kas',
          title: 'Buka & Tutup Shift (Blind Z-Report)',
          detail: 'Wajib menghitung modal awal laci saat buka shift dan menyetor uang fisik sesuai Z-Report saat tutup shift. QRIS/Transfer wajib dicek mutasi masuk sebelum klik lunas.',
          required: true
        },
        {
          id: 'bkl-ksr-2',
          category: 'Penerimaan SPK',
          title: 'Catat Plat Nomor, KM & Nomor WA Aktif',
          detail: 'Setiap kendaraan masuk wajib didaftarkan lengkap dengan Plat Nomor, KM/Odometer, keluhan, dan No. WhatsApp pelanggan agar nota digital & reminder ganti oli berjalan.',
          required: true
        },
        {
          id: 'bkl-ksr-3',
          category: 'Harga & Anti-Fraud',
          title: 'Kepatuhan 3-Tier Harga & Larangan Void Sepihak',
          detail: 'Gunakan tier harga (Umum/Mitra/Grosir) sesuai status pelanggan. Diskon manual, pembatalan SPK, atau retur part wajib dengan persetujuan Owner/Manager.',
          required: true
        },
        {
          id: 'bkl-ksr-4',
          category: 'Dokumen & Garansi',
          title: 'Penyerahan Nota Resmi & Edukasi Garansi',
          detail: 'Pastikan pelanggan menerima nota thermal / tautan nota WA resmi serta penjelasan garansi servis sebelum meninggalkan bengkel.',
          required: true
        }
      ]
    },
    {
      vertical: 'BENGKEL',
      roleCode: 'MANAGER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Kepala Bengkel / Manager',
      defaultWorkHours: 'Senin – Sabtu, 08:00 – 17:30 WIB',
      contractBody: BENGKEL_KASIR_CONTRACT,
      sopChecklist: [
        {
          id: 'bkl-mgr-1',
          category: 'Kontrol Kualitas',
          title: 'Supervisi Pit & Penanganan Komplain Garansi',
          detail: 'Memastikan distribusi SPK merata ke seluruh mekanik serta melakukan QC akhir pada pekerjaan berat (turun mesin, kaki-kaki, kelistrikan).',
          required: true
        },
        {
          id: 'bkl-mgr-2',
          category: 'Inventaris',
          title: 'Stok Opname Mingguan & Approval Defecta',
          detail: 'Memeriksa kesesuaian stok fisik sparepart fast-moving (oli, kampas, busi, ban) setiap minggu dan memvalidasi permintaan kulakan/faktur supplier.',
          required: true
        },
        {
          id: 'bkl-mgr-3',
          category: 'Keuangan & Audit',
          title: 'Verifikasi Z-Report & Piutang B2B',
          detail: 'Memastikan penutupan kas harian zero-variance, memantau penagihan Invoice B2B tepat waktu, dan menjaga keamanan data laporan keuangan.',
          required: true
        }
      ]
    }
  ],
  CAFE: [
    {
      vertical: 'CAFE',
      roleCode: 'CASHIER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Kasir / Barista Kafe',
      defaultWorkHours: 'Shift 8 Jam (Sesuai Jadwal Mingguan)',
      contractBody: UNIVERSAL_STAFF_CONTRACT,
      sopChecklist: [
        {
          id: 'cf-ksr-1',
          category: 'Kasir & Shift',
          title: 'Prosedur Buka-Tutup Shift & Z-Report',
          detail: 'Wajib menghitung modal laci awal, mencatat setiap transaksi ke POS sebelum menyajikan pesanan, dan melakukan setor kas akurat saat closing.',
          required: true
        },
        {
          id: 'cf-ksr-2',
          category: 'Resep & Waste',
          title: 'Takaran Resep Standar & Catat Food Waste',
          detail: 'Menyajikan minuman/makanan sesuai gramasi resep BOM dan mencatat setiap bahan rusak/tumpah pada menu Waste agar stok akurat.',
          required: true
        },
        {
          id: 'cf-ksr-3',
          category: 'Kebersihan',
          title: 'SOP Opening & Closing Bar/Dapur',
          detail: 'Menyelesaikan seluruh checklist kebersihan area kerja, mesin kopi, dan penyimpanan bahan sebelum serah terima shift.',
          required: true
        }
      ]
    }
  ],
  RETAIL: [
    {
      vertical: 'RETAIL',
      roleCode: 'CASHIER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Kasir & Pramuniaga Toko',
      defaultWorkHours: 'Senin – Sabtu, 08:00 – 17:00 WIB',
      contractBody: UNIVERSAL_STAFF_CONTRACT,
      sopChecklist: [
        {
          id: 'rt-ksr-1',
          category: 'Kasir Barcode',
          title: 'Scan Akurat & Cek Satuan (Pcs/Pak/Dus)',
          detail: 'Pastikan satuan jual (Ecer/Grosir/Dus) sesuai barang yang diserahkan kepada pelanggan sebelum menyelesaikan pembayaran.',
          required: true
        },
        {
          id: 'rt-ksr-2',
          category: 'Piutang & Surat Jalan',
          title: 'Validasi Plafon Bon & Surat Jalan',
          detail: 'Transaksi tempo wajib diverifikasi plafon piutangnya dan setiap pengiriman armada wajib dilengkapi Surat Jalan resmi.',
          required: true
        },
        {
          id: 'rt-ksr-3',
          category: 'Shift',
          title: 'Tanggung Jawab Laci Kasir & Stok Rak',
          detail: 'Wajib tutup shift dengan Z-Report jujur dan melaporkan barang yang mendekati stok minimum atau mendekati kedaluwarsa.',
          required: true
        }
      ]
    }
  ],
  LAUNDRY: [
    {
      vertical: 'LAUNDRY',
      roleCode: 'CASHIER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Kasir & Operator Laundry',
      defaultWorkHours: 'Shift 8 Jam (08:00 – 16:00 / 13:00 – 21:00)',
      contractBody: UNIVERSAL_STAFF_CONTRACT,
      sopChecklist: [
        {
          id: 'lnd-1',
          category: 'Penerimaan',
          title: 'Timbang Akurat, Hitung Potong & Cek Noda',
          detail: 'Wajib menimbang cucian di depan pelanggan, menghitung jumlah pakaian, dan mencatat kondisi noda/sobek awal pada nota.',
          required: true
        },
        {
          id: 'lnd-2',
          category: 'Proses & Rak',
          title: 'Update Kanban Status & Nomor Rak Simpan',
          detail: 'Memperbarui status cucian hingga penempatan nomor rak simpan agar tidak tertukar dan notifikasi WA siap ambil terkirim tepat waktu.',
          required: true
        }
      ]
    }
  ],
  RENTAL: [
    {
      vertical: 'RENTAL',
      roleCode: 'CASHIER',
      docType: 'CONTRACT_SOP',
      name: 'Kontrak Kerja & SOP Admin & Staf Fitting Busana',
      defaultWorkHours: 'Selasa – Minggu, 09:00 – 18:00 WIB',
      contractBody: UNIVERSAL_STAFF_CONTRACT,
      sopChecklist: [
        {
          id: 'rnt-1',
          category: 'Booking',
          title: 'Cek Kalender H-Day & Catat Deposit Jaminan',
          detail: 'Pastikan jadwal sewa tidak bentrok pada kalender dan catat nominal DP serta uang jaminan deposit secara resmi di sistem.',
          required: true
        },
        {
          id: 'rnt-2',
          category: 'Serah Terima',
          title: 'Checklist Aksesoris & QC Pengembalian',
          detail: 'Periksa kelengkapan busana & aksesoris saat pengambilan maupun pengembalian sebelum mencairkan kembali uang deposit.',
          required: true
        }
      ]
    }
  ]
};

export function formatCurrencyIDR(amount: number): string {
  return `Rp ${Math.round(Number(amount || 0)).toLocaleString('id-ID')}`;
}

export function formatDateID(date: Date | string | null | undefined): string {
  if (!date) return '-';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta'
  });
}

export function getContractKindLabel(kind: string): string {
  switch ((kind || '').toUpperCase()) {
    case 'PROBATION':
      return 'Masa Percobaan (Probation)';
    case 'FULL_TIME':
      return 'Karyawan Tetap (PKWTT)';
    case 'DAILY_WORKER':
      return 'Pekerja Harian Lepas (Daily Worker)';
    case 'PKWT':
    default:
      return 'Karyawan Kontrak Waktu Tertentu (PKWT)';
  }
}

export function renderContractTemplate(body: string, vars: ContractRenderVars): string {
  const map: Record<string, string> = {
    '{{docNumber}}': vars.docNumber,
    '{{storeName}}': vars.storeName,
    '{{storeAddress}}': vars.storeAddress,
    '{{storePhone}}': vars.storePhone,
    '{{ownerName}}': vars.ownerName,
    '{{employeeName}}': vars.employeeName,
    '{{employeeNik}}': vars.employeeNik || '-',
    '{{employeePhone}}': vars.employeePhone || '-',
    '{{employeeAddress}}': vars.employeeAddress || '-',
    '{{roleTitle}}': vars.roleTitle,
    '{{contractKindLabel}}': vars.contractKindLabel,
    '{{startDateLabel}}': vars.startDateLabel,
    '{{endDateLabel}}': vars.endDateLabel,
    '{{baseSalaryLabel}}': vars.baseSalaryLabel,
    '{{mealAllowanceLabel}}': vars.mealAllowanceLabel,
    '{{commissionScheme}}': vars.commissionScheme,
    '{{workHours}}': vars.workHours,
    '{{issuedDateLabel}}': vars.issuedDateLabel
  };

  let out = String(body || '');
  for (const [token, value] of Object.entries(map)) {
    out = out.split(token).join(value);
  }
  return out;
}

export function generateSignToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  return { rawToken, tokenHash };
}

export function hashSignToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

export function normalizePhoneForWa(rawPhone: string): string {
  let digits = String(rawPhone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  if (!digits.startsWith('62') && digits.length >= 9 && digits.length <= 12) {
    digits = '62' + digits;
  }
  return digits;
}

export function maskNik(nik?: string | null): string | null {
  if (!nik) return null;
  const clean = String(nik).trim();
  if (clean.length <= 8) return clean;
  return `${clean.slice(0, 4)}********${clean.slice(-4)}`;
}

export class HrDocumentService {
  async ensureDefaultTemplatesForTenant(tenantId: string, businessType?: string) {
    let vertical = String(businessType || '').toUpperCase();
    if (!vertical) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { businessType: true }
      });
      vertical = String(tenant?.businessType || 'BENGKEL').toUpperCase();
    }

    const seeds = DEFAULT_HR_TEMPLATES_BY_VERTICAL[vertical] || DEFAULT_HR_TEMPLATES_BY_VERTICAL.BENGKEL;

    const existing = await prisma.employeeDocumentTemplate.findMany({
      where: { tenantId },
      select: { roleCode: true, docType: true, name: true }
    });
    const existingKeys = new Set(existing.map(t => `${t.roleCode}::${t.docType}::${t.name}`));

    for (const seed of seeds) {
      const key = `${seed.roleCode}::${seed.docType}::${seed.name}`;
      if (!existingKeys.has(key)) {
        await prisma.employeeDocumentTemplate.create({
          data: {
            tenantId,
            vertical: seed.vertical,
            roleCode: seed.roleCode,
            docType: seed.docType,
            name: seed.name,
            contractBody: seed.contractBody,
            sopChecklistJson: JSON.stringify(seed.sopChecklist),
            defaultWorkHours: seed.defaultWorkHours,
            isActive: true
          }
        });
      }
    }

    return prisma.employeeDocumentTemplate.findMany({
      where: { tenantId },
      orderBy: [{ roleCode: 'asc' }, { createdAt: 'asc' }]
    });
  }

  async resetDefaultTemplatesForTenant(tenantId: string, businessType?: string) {
    let vertical = String(businessType || '').toUpperCase();
    if (!vertical) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { businessType: true }
      });
      vertical = String(tenant?.businessType || 'BENGKEL').toUpperCase();
    }

    const seeds = DEFAULT_HR_TEMPLATES_BY_VERTICAL[vertical] || DEFAULT_HR_TEMPLATES_BY_VERTICAL.BENGKEL;
    for (const seed of seeds) {
      await prisma.employeeDocumentTemplate.upsert({
        where: {
          tenantId_roleCode_docType_name: {
            tenantId,
            roleCode: seed.roleCode,
            docType: seed.docType,
            name: seed.name
          }
        },
        update: {
          vertical: seed.vertical,
          contractBody: seed.contractBody,
          sopChecklistJson: JSON.stringify(seed.sopChecklist),
          defaultWorkHours: seed.defaultWorkHours,
          isActive: true
        },
        create: {
          tenantId,
          vertical: seed.vertical,
          roleCode: seed.roleCode,
          docType: seed.docType,
          name: seed.name,
          contractBody: seed.contractBody,
          sopChecklistJson: JSON.stringify(seed.sopChecklist),
          defaultWorkHours: seed.defaultWorkHours,
          isActive: true
        }
      });
    }

    return prisma.employeeDocumentTemplate.findMany({
      where: { tenantId },
      orderBy: [{ roleCode: 'asc' }, { createdAt: 'asc' }]
    });
  }

  async generateNextDocNumber(tenantId: string, contractKind: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefixKind =
      contractKind === 'PROBATION'
        ? 'PRB'
        : contractKind === 'FULL_TIME'
        ? 'PKWTT'
        : contractKind === 'DAILY_WORKER'
        ? 'DW'
        : 'PKWT';
    const prefix = `HR/${prefixKind}/${year}/`;

    const existingCount = await prisma.employeeDocument.count({
      where: {
        tenantId,
        docNumber: { startsWith: prefix }
      }
    });

    for (let attempt = 1; attempt <= 20; attempt++) {
      const seq = String(existingCount + attempt).padStart(3, '0');
      const candidate = `${prefix}${seq}`;
      const conflict = await prisma.employeeDocument.findFirst({
        where: { tenantId, docNumber: candidate },
        select: { id: true }
      });
      if (!conflict) return candidate;
    }

    return `${prefix}${Date.now().toString().slice(-5)}`;
  }

  async resolveCommissionSnapshot(tenantId: string, userId: number): Promise<string> {
    const mp = await prisma.mechanicProfile.findFirst({
      where: { tenantId, userId },
      select: { commissionType: true, commissionRate: true }
    });
    if (!mp || mp.commissionType === 'NONE' || mp.commissionRate <= 0) {
      return 'Tidak ada komisi khusus (mengikuti kebijakan insentif usaha)';
    }
    if (mp.commissionType === 'PERCENT') {
      const pct = mp.commissionRate <= 1 ? Math.round(mp.commissionRate * 1000) / 10 : mp.commissionRate;
      return `Komisi Mekanik ${pct}% dari subtotal jasa SPK yang lunas`;
    }
    if (mp.commissionType === 'FLAT') {
      return `Komisi Mekanik Tetap ${formatCurrencyIDR(mp.commissionRate)} per SPK selesai & lunas`;
    }
    return 'Mengikuti kebijakan komisi manajemen';
  }
}

export const hrDocumentService = new HrDocumentService();
