export const SUPPORT_WHATSAPP_NUMBER =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SUPPORT_WHATSAPP) ||
  '6281234567890';

export function buildSupportWaUrl(message: string): string {
  const digits = String(SUPPORT_WHATSAPP_NUMBER).replace(/[^0-9]/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export interface BeforeAfterItem {
  id: string;
  category: string;
  before: string;
  after: string;
  impactTag: string;
}

export const BENGKEL_BEFORE_AFTER: BeforeAfterItem[] = [
  {
    id: 'stok-sparepart',
    category: 'Stok & HPP Sparepart',
    before: 'Sparepart sering selisih atau hilang tanpa tahu dipakai di motor mana.',
    after: 'Setiap part yang masuk SPK otomatis memotong stok gudang & mencatat HPP Moving Average.',
    impactTag: 'Stok Terkunci Real-Time'
  },
  {
    id: 'komisi-mekanik',
    category: 'Komisi Mekanik',
    before: 'Pusing rekap nota kertas tiap akhir minggu, rawan salah hitung & debat dengan montir.',
    after: 'Komisi mekanik (% jasa / nominal tetap) terhitung otomatis saat SPK lunas + Leaderboard & Payout.',
    impactTag: 'Hemat 15+ Jam/Bulan'
  },
  {
    id: 'repeat-order',
    category: 'Repeat Order Ganti Oli',
    before: 'Pelanggan servis sekali lalu lupa balik karena tidak ada staf yang sempat follow-up WA.',
    after: 'WhatsApp Gateway otomatis mengirim pengingat ganti oli 60 hari pasca servis (anti-spam).',
    impactTag: 'Pelanggan Balik Otomatis'
  },
  {
    id: 'tier-harga',
    category: 'Harga Umum vs Mitra',
    before: 'Harga sparepart beda-beda (Umum, Ojol/Mitra, Grosir) sering salah ketik atau dimainkan kasir.',
    after: '3-Tier harga terkunci dari server. Kasir tinggal pilih tier — tidak bisa dimanipulasi ke Rp 0.',
    impactTag: 'Anti-Fraud Harga'
  },
  {
    id: 'invoice-b2b',
    category: 'Tagihan Fleet / B2B',
    before: 'Tagihan armada perusahaan masih direkap manual pakai Excel dan sering telat ditagih.',
    after: 'Gabungkan banyak SPK korporat ke 1 Invoice B2B PDF A4 berkop surat & kirim tagihan 1-klik via WA.',
    impactTag: 'Cair Lebih Cepat'
  },
  {
    id: 'rbac-akses',
    category: 'Privasi Laba Pemilik',
    before: 'Kasir dan mekanik bisa mengintip total omzet harian, modal beli part, dan laba bersih pemilik.',
    after: 'RBAC ketat per jabatan: Mekanik hanya lihat antrean SPK; Kasir tidak bisa melihat HPP & Laba.',
    impactTag: 'Data Keuangan Aman'
  }
];

export interface BengkelWaScenario {
  key: 'SPK_CREATED' | 'SPK_DONE' | 'SPK_PAID' | 'OIL_REMINDER' | 'B2B_INVOICE';
  label: string;
  shortLabel: string;
  triggerLabel: string;
  mode: 'Otomatis' | 'Auto Cron Harian' | '1-Klik';
  benefitHeadline: string;
  benefitDesc: string;
  customerName: string;
  customerPlate: string;
  sentTime: string;
  messageLines: string[];
  linkPreview?: {
    title: string;
    subtitle: string;
    url: string;
  };
}

export const BENGKEL_WA_SCENARIOS: BengkelWaScenario[] = [
  {
    key: 'SPK_CREATED',
    label: '1. SPK Masuk',
    shortLabel: 'SPK Masuk',
    triggerLabel: 'Terkirim otomatis saat SPK dibuat kasir / SA',
    mode: 'Otomatis',
    benefitHeadline: 'Kesan bengkel modern sejak detik pertama motor masuk',
    benefitDesc: 'Pelanggan langsung mendapat nomor antrean SPK, keluhan tercatat, dan estimasi awal tanpa menunggu nota kertas.',
    customerName: 'Pak Hendra Wijaya',
    customerPlate: 'Honda Vario 160 • DD 4512 AB',
    sentTime: '09:14',
    messageLines: [
      'Halo *Pak Hendra*, kendaraan Anda *Honda Vario 160 (DD 4512 AB)* telah terdaftar di *Bengkel Jaya Motor*.',
      '',
      '📋 *No. SPK:* SPK-2026-0142',
      '🔧 *Keluhan:* Servis rutin + rem depan bunyi',
      '👨‍🔧 *Mekanik:* Mas Budi (Pit 2)',
      '💰 *Estimasi Awal:* Rp 168.000',
      '',
      'Kami akan kabari otomatis via WhatsApp begitu kendaraan Anda selesai dikerjakan. Terima kasih!'
    ]
  },
  {
    key: 'SPK_DONE',
    label: '2. Servis Selesai',
    shortLabel: 'Siap Diambil',
    triggerLabel: 'Terkirim otomatis saat mekanik klik "Selesai"',
    mode: 'Otomatis',
    benefitHeadline: 'Stall cepat kosong, kasir tidak perlu telepon satu per satu',
    benefitDesc: 'Begitu mekanik menyelesaikan pengerjaan di HP/tablet pit, pelanggan langsung mendapat kabar motor siap dijemput.',
    customerName: 'Pak Hendra Wijaya',
    customerPlate: 'Honda Vario 160 • DD 4512 AB',
    sentTime: '10:02',
    messageLines: [
      'Kabar baik *Pak Hendra*! ✅',
      'Servis kendaraan *Honda Vario 160 (DD 4512 AB)* (SPK-2026-0142) telah *SELESAI* dikerjakan.',
      '',
      '💵 *Total Tagihan:* Rp 168.000',
      '📍 Kendaraan sudah siap diambil di *Bengkel Jaya Motor*.',
      '',
      'Lihat rincian nota digital Anda di sini:'
    ],
    linkPreview: {
      title: 'Nota SPK Digital #SPK-2026-0142',
      subtitle: 'Bengkel Jaya Motor • 2 Sparepart + 1 Jasa • Rp 168.000',
      url: 'codenusa.id/invoice/spk/SPK-2026-0142?t=signed'
    }
  },
  {
    key: 'SPK_PAID',
    label: '3. Lunas & Garansi',
    shortLabel: 'Nota Lunas',
    triggerLabel: 'Terkirim otomatis setelah pembayaran SPK',
    mode: 'Otomatis',
    benefitHeadline: 'Struk digital anti-hilang lengkap dengan catatan garansi',
    benefitDesc: 'Pelanggan tetap menyimpan bukti servis & garansi di WhatsApp meski nota thermal kertas sudah pudar atau hilang.',
    customerName: 'Pak Hendra Wijaya',
    customerPlate: 'Honda Vario 160 • DD 4512 AB',
    sentTime: '10:28',
    messageLines: [
      'Terima kasih *Pak Hendra*! Pembayaran SPK *SPK-2026-0142* telah kami terima *LUNAS*.',
      '',
      '🏍️ *Kendaraan:* Honda Vario 160 (DD 4512 AB)',
      '💳 *Metode:* QRIS • *Total:* Rp 168.000',
      '🛡️ *Garansi Servis:* 7 Hari / 500 KM',
      '',
      'Simpan tautan nota resmi di bawah untuk riwayat perawatan kendaraan Anda:'
    ],
    linkPreview: {
      title: 'LUNAS — Nota Resmi #SPK-2026-0142',
      subtitle: 'Garansi 7 Hari • Bengkel Jaya Motor',
      url: 'codenusa.id/invoice/spk/SPK-2026-0142?t=verified'
    }
  },
  {
    key: 'OIL_REMINDER',
    label: '4. Auto-Reminder Oli',
    shortLabel: 'Reminder Oli',
    triggerLabel: 'Cron otomatis setiap hari (08:00–18:59 WIB, anti-spam 45 hari)',
    mode: 'Auto Cron Harian',
    benefitHeadline: 'Mesin repeat order otomatis yang bikin pelanggan balik lagi',
    benefitDesc: 'Sistem otomatis mendeteksi kendaraan yang sudah 60 hari sejak servis terakhir dan menyapa pelanggan atas nama bengkel Anda.',
    customerName: 'Pak Hendra Wijaya',
    customerPlate: 'Honda Vario 160 • DD 4512 AB',
    sentTime: '09:00',
    messageLines: [
      'Halo *Pak Hendra*, salam sehat dari *Bengkel Jaya Motor*! 👋',
      '',
      'Sudah *2 bulan* sejak servis terakhir *Honda Vario 160 (DD 4512 AB)* pada *03 Okt 2026*.',
      'Saatnya cek kondisi & *ganti oli rutin* agar tarikan mesin tetap enteng dan awet.',
      '',
      'Balas pesan ini untuk booking antrean cepat tanpa antre lama hari ini!'
    ]
  },
  {
    key: 'B2B_INVOICE',
    label: '5. Tagihan Fleet B2B',
    shortLabel: 'Invoice B2B',
    triggerLabel: 'Kirim 1-klik dari menu Invoice B2B (status DRAFT → SENT)',
    mode: '1-Klik',
    benefitHeadline: 'Tagih piutang armada korporat lebih rapi & cepat cair',
    benefitDesc: 'Gabungkan puluhan SPK perusahaan ke 1 rekap Invoice B2B lengkap dengan tanggal jatuh tempo dan kirim langsung ke bagian finance klien.',
    customerName: 'Finance PT Logistik Nusantara',
    customerPlate: 'Rekap 6 Unit Armada Operasional',
    sentTime: '13:45',
    messageLines: [
      'Yth. *Finance PT Logistik Nusantara*,',
      'Berikut tagihan rekap servis armada dari *Bengkel Jaya Motor*:',
      '',
      '🧾 *No. Invoice:* INV-B2B-2026-0018',
      '📅 *Jatuh Tempo:* 17 Des 2026',
      '📦 *Daftar SPK:* SPK-0118, SPK-0124, SPK-0131 (+3 lainnya)',
      '💰 *Total Tagihan:* Rp 3.450.000',
      '',
      'Lampiran PDF A4 berkop surat dapat diunduh melalui kasir/email. Terima kasih atas kerja samanya.'
    ]
  }
];

export type BengkelPriceTier = 'UMUM' | 'MITRA' | 'GROSIR';

export interface BengkelSimItem {
  id: string;
  name: string;
  sku: string;
  type: 'PART' | 'SERVICE';
  stock?: number;
  hpp: number;
  commissionPct: number;
  prices: Record<BengkelPriceTier, number>;
}

export const BENGKEL_SIMULATOR_CATALOG: BengkelSimItem[] = [
  {
    id: 'part-oli-mpx2',
    name: 'Oli MPX2 Matic 0.8L',
    sku: 'OLI-MPX2-08',
    type: 'PART',
    stock: 34,
    hpp: 41000,
    commissionPct: 0,
    prices: { UMUM: 58000, MITRA: 52000, GROSIR: 48000 }
  },
  {
    id: 'part-kampas-rem',
    name: 'Kampas Rem Depan Ori',
    sku: 'KMP-FR-ORI',
    type: 'PART',
    stock: 19,
    hpp: 32000,
    commissionPct: 0,
    prices: { UMUM: 55000, MITRA: 48000, GROSIR: 44000 }
  },
  {
    id: 'part-vanbelt',
    name: 'V-Belt Set Roller Vario',
    sku: 'VBL-VAR-160',
    type: 'PART',
    stock: 11,
    hpp: 118000,
    commissionPct: 0,
    prices: { UMUM: 165000, MITRA: 148000, GROSIR: 138000 }
  },
  {
    id: 'srv-tuneup',
    name: 'Jasa Tune-Up & Injeksi',
    sku: 'JASA-TU-INJ',
    type: 'SERVICE',
    hpp: 0,
    commissionPct: 20,
    prices: { UMUM: 75000, MITRA: 60000, GROSIR: 55000 }
  },
  {
    id: 'srv-cvt',
    name: 'Jasa Servis CVT Lengkap',
    sku: 'JASA-CVT-FULL',
    type: 'SERVICE',
    hpp: 0,
    commissionPct: 20,
    prices: { UMUM: 60000, MITRA: 50000, GROSIR: 45000 }
  },
  {
    id: 'srv-ganti-oli',
    name: 'Jasa Ganti Oli & Cek Rem',
    sku: 'JASA-OLI-CHK',
    type: 'SERVICE',
    hpp: 0,
    commissionPct: 20,
    prices: { UMUM: 25000, MITRA: 20000, GROSIR: 15000 }
  }
];

export interface BengkelSimStallTicket {
  id: string;
  plate: string;
  vehicle: string;
  customer: string;
  mechanic: string;
  pit: string;
  elapsed: string;
  total: number;
  items: string[];
  status: 'PENDING' | 'IN_PROGRESS' | 'DONE';
}

export const INITIAL_BENGKEL_STALLS: BengkelSimStallTicket[] = [
  {
    id: 'SPK-0142',
    plate: 'DD 4512 AB',
    vehicle: 'Honda Vario 160',
    customer: 'Pak Hendra',
    mechanic: 'Mas Budi',
    pit: 'Pit 1',
    elapsed: '18 mnt',
    total: 188000,
    items: ['1x Oli MPX2 Matic 0.8L', '1x Kampas Rem Depan Ori', '1x Jasa Tune-Up & Injeksi'],
    status: 'IN_PROGRESS'
  },
  {
    id: 'SPK-0143',
    plate: 'DD 8821 KQ',
    vehicle: 'Yamaha NMAX 155',
    customer: 'Bu Siska',
    mechanic: 'Mas Andi',
    pit: 'Pit 2',
    elapsed: '07 mnt',
    total: 225000,
    items: ['1x V-Belt Set Roller', '1x Jasa Servis CVT Lengkap'],
    status: 'PENDING'
  },
  {
    id: 'SPK-0141',
    plate: 'DD 1904 XY',
    vehicle: 'Toyota Avanza 1.5',
    customer: 'PT Logistik',
    mechanic: 'Mas Rudi',
    pit: 'Pit 3',
    elapsed: '42 mnt',
    total: 540000,
    items: ['4L Oli Mesin Synthetic', '1x Filter Oli Ori', '1x Jasa Servis Berkala'],
    status: 'DONE'
  }
];

export interface LandingFaqItem {
  q: string;
  a: string;
}

export const BENGKEL_FAQS: LandingFaqItem[] = [
  {
    q: 'Apakah data sparepart, harga beli (HPP), dan riwayat plat nomor saya aman dari bengkel lain?',
    a: '100% terisolasi. Setiap bengkel diproteksi dengan Row-Level Security (RLS) tingkat database sehingga bengkel lain mustahil melihat data Anda. Anda juga dapat mengunduh Backup Data mandiri kapan saja.'
  },
  {
    q: 'Bagaimana cara kerja WhatsApp Gateway? Apakah ada biaya tambahan per pesan?',
    a: 'Anda cukup scan QR menggunakan nomor WhatsApp bengkel Anda sendiri (seperti WhatsApp Web). Tidak ada biaya potong pulsa atau saldo API per pesan, lengkap dengan fallback gratis ke link wa.me jika HP bengkel sedang offline.'
  },
  {
    q: 'Mekanik di bengkel saya kurang terbiasa dengan aplikasi rumit — apakah tetap bisa dipakai?',
    a: 'Sangat bisa. Tampilan HP mekanik dibuat super sederhana: mereka hanya melihat daftar SPK tugasnya dan menekan 1 tombol "Mulai Kerjakan" → "Selesai". Bahkan jika bengkel belum memberi HP ke mekanik, kasir/SA tetap bisa mengontrol semua status dari 1 tablet.'
  },
  {
    q: 'Apakah kasir tetap bisa melayani servis jika Wi-Fi di bengkel mendadak mati?',
    a: 'Bisa. CodeNusa mendukung mode Offline-First di browser kasir sehingga pencatatan dan cetak struk thermal tetap berjalan, lalu otomatis tersinkronisasi ke cloud saat koneksi internet kembali.'
  },
  {
    q: 'Apakah cocok untuk bengkel motor sekaligus bengkel mobil atau spesialis ban/oli?',
    a: 'Ya. Formulir kendaraan mendukung motor maupun mobil (Plat Nomor, Merek/Tipe, KM/Odometer, No. Rangka/VIN, Keluhan), 3 tingkat harga (Umum/Mitra/Grosir), pajak default 0% (bisa diaktifkan bila PKP), hingga cetak Invoice B2B A4 untuk armada perusahaan.'
  },
  {
    q: 'Saya sudah punya ratusan item sparepart di Excel/nota, apakah harus input satu per satu?',
    a: 'Tidak perlu. Tersedia fitur import katalog massal dan khusus pendaftar periode peluncuran, tim kami membantu proses import master sparepart awal Anda secara gratis.'
  }
];

export const GENERAL_FAQS: LandingFaqItem[] = [
  {
    q: 'Apakah masa uji coba 14 hari benar-benar gratis?',
    a: 'Ya, 100% gratis tanpa kartu kredit. Anda langsung mendapatkan modul lengkap sesuai jenis usaha yang dipilih (Kafe, Bengkel, Grosir, Laundry, atau Sewa Busana) untuk diuji di operasional harian.'
  },
  {
    q: 'Apakah data transaksi & katalog saya hilang setelah masa uji coba berakhir?',
    a: 'Tidak. Seluruh produk, pelanggan, dan riwayat transaksi tersimpan aman di database terisolasi. Saat Anda melanjutkan langganan, semua data langsung siap dipakai tanpa input ulang.'
  },
  {
    q: 'Apakah aplikasi bisa tetap berjalan saat koneksi internet di toko mati?',
    a: 'Bisa! CodeNusa POS dirancang Offline-First agar transaksi kasir dan cetak struk thermal tetap jalan saat sinyal terganggu, lalu otomatis sinkron ke server saat internet kembali normal.'
  },
  {
    q: 'Apakah saya bisa mencoba dulu tanpa mengisi formulir pendaftaran?',
    a: 'Sangat bisa! Klik tombol "Coba Demo (1-Klik)" untuk langsung masuk ke akun demo nyata dengan data contoh lengkap sesuai industri usaha Anda.'
  }
];
