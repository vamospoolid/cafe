import React, { useState, useEffect, useContext } from 'react';
import {
  Sparkles,
  Store,
  ChefHat,
  BarChart3,
  ShieldCheck,
  Zap,
  CreditCard,
  Printer,
  Smartphone,
  Monitor,
  Clock,
  Check,
  X,
  ArrowRight,
  Users,
  Package,
  QrCode,
  CheckCircle2,
  RefreshCw,
  Plus,
  Minus,
  Trash2,
  HeartHandshake,
  MessageCircle,
  Laptop,
  ChevronDown,
  Wrench,
  ScanBarcode,
  FileText,
  CheckCheck
} from 'lucide-react';
import { TenantRegisterWizard } from './TenantRegisterWizard';
import { POSContext } from '../context/POSContext';
import { toast } from '../utils/alert';
import {
  VERTICAL_LANDING_ITEMS,
  INDUSTRY_SOLUTIONS,
  type VerticalId
} from '../data/verticalLandingData';
import {
  BENGKEL_BEFORE_AFTER,
  BENGKEL_FAQS,
  GENERAL_FAQS,
  buildSupportWaUrl
} from '../data/bengkelLandingData';
import { BengkelWhatsAppShowcase } from './landing/BengkelWhatsAppShowcase';
import { BengkelInteractiveSimulator } from './landing/BengkelInteractiveSimulator';
import { BengkelRoiCalculator } from './landing/BengkelRoiCalculator';

interface LandingPageProps {
  onNavigateLogin?: () => void;
  onLaunchDemo?: () => void;
  initialVertical?: VerticalId;
}

interface CartItem {
  id: number;
  name: string;
  price: number;
  qty: number;
  category: string;
}

const DEMO_ACCOUNTS = [
  {
    id: 'bengkel' as VerticalId,
    name: 'Jakarta Motor Service & Parts',
    verticalLabel: 'Otomotif • Bengkel Motor & Mobil',
    badge: 'Bengkel Servis',
    icon: '🔧',
    username: 'jakartamotor',
    password: '123456',
    fallbackUser: undefined,
    desc: 'SPK digital pit mekanik, WhatsApp Gateway 5 skenario, komisi montir otomatis, 3-tier harga, dan riwayat plat nomor.',
    features: ['SPK / Work Order & Papan Pit', 'Komisi Mekanik & Leaderboard', 'Riwayat Nopol & WA Ganti Oli', '3-Tier Harga & Invoice B2B A4'],
    btnGradient: 'from-orange-500 to-amber-500',
    badgeBg: 'bg-orange-50 border-orange-200 text-orange-800'
  },
  {
    id: 'cafe' as VerticalId,
    name: 'Kopinusa Coffee & Eatery',
    verticalLabel: 'F&B • Kafe & Resto',
    badge: 'Artisan Cafe',
    icon: '☕',
    username: 'kopinusa',
    password: '123456',
    fallbackUser: undefined,
    desc: 'Denah tata letak meja interaktif, antrean Kitchen Display (KDS), dan auto-deduct resep bahan baku (BOM).',
    features: ['Kitchen Display (KDS)', 'Layout Denah Meja', 'Resep Bahan Baku (BOM)', 'QRIS Dinamis'],
    btnGradient: 'from-amber-600 to-orange-600',
    badgeBg: 'bg-amber-50 border-amber-200 text-amber-800'
  },
  {
    id: 'retail' as VerticalId,
    name: 'Sabar Jaya Grosir & Sembako',
    verticalLabel: 'Retail • Grosir & Kelontong',
    badge: 'Grosir & Mart',
    icon: '🛒',
    username: 'sabarjaya',
    password: '123456',
    fallbackUser: undefined,
    desc: 'Kasir barcode keyboard-first cepat, konversi multi-satuan bertingkat (Dus/Pak/Pcs), dan buku piutang bon tempo.',
    features: ['Barcode Scanner Cepat', 'Multi-Satuan UOM Bertingkat', 'Harga Grosir vs Eceran', 'Buku Piutang Bon Tempo'],
    btnGradient: 'from-blue-600 to-cyan-600',
    badgeBg: 'bg-blue-50 border-blue-200 text-blue-800'
  },
  {
    id: 'laundry' as VerticalId,
    name: 'FreshClean Laundry & Care',
    verticalLabel: 'Jasa • Laundry Kiloan & Satuan',
    badge: 'Laundry Kiloan',
    icon: '🧺',
    username: 'laundry1',
    password: '123456',
    fallbackUser: undefined,
    desc: 'Input timbangan desimal kg, papan kanban cucian 5 tahap, manajemen nomor rak simpan, dan WhatsApp notifikasi.',
    features: ['Timbangan Desimal (Kg)', 'Kanban Status Cucian 5 Tahap', 'Nomor Rak Simpan', 'WhatsApp Notif Selesai'],
    btnGradient: 'from-cyan-600 to-teal-600',
    badgeBg: 'bg-cyan-50 border-cyan-200 text-cyan-800'
  },
  {
    id: 'rental' as VerticalId,
    name: 'Sanggar Busana Adat Bugis',
    verticalLabel: 'Sewa • Rental Baju Bodo & Jas Tutup',
    badge: 'Sewa Busana',
    icon: '👘',
    username: 'sewabajubodo',
    password: '123456',
    fallbackUser: 'owner_rental',
    desc: 'Kalender booking sewa, hitung denda telat otomatis, uang jaminan deposit, dan paket rias adat komplit.',
    features: ['Jadwal Pinjam & Kembali', 'Denda Keterlambatan Otomatis', 'Uang Jaminan Deposit', 'Fitting & Paket Rias Adat'],
    btnGradient: 'from-rose-600 to-pink-600',
    badgeBg: 'bg-rose-50 border-rose-200 text-rose-800'
  }
];

export const LandingPageView: React.FC<LandingPageProps> = ({
  onNavigateLogin = () => {
    window.location.href = '/login';
  },
  initialVertical
}) => {
  const posContext = useContext(POSContext);
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [selectedPlanCode, setSelectedPlanCode] = useState('GROWTH');
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'YEARLY'>('YEARLY');
  const [activeCafeTab, setActiveCafeTab] = useState<'pos' | 'kds' | 'warehouse' | 'analytics'>('pos');
  const [activeSolutionIndex, setActiveSolutionIndex] = useState<number>(0);
  const [openFaqIdx, setOpenFaqIdx] = useState<number>(0);
  const [verticalMenuOpen, setVerticalMenuOpen] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoTarget, setDemoTarget] = useState<string | null>(null);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [showStickyMobileBar, setShowStickyMobileBar] = useState(false);

  // Resolve initial vertical: explicit route prop > URL ?vertical= > Flagship default 'bengkel'
  const resolveInitialVertical = (): VerticalId => {
    if (initialVertical) return initialVertical;
    if (typeof window !== 'undefined') {
      const path = window.location.pathname.toLowerCase();
      if (path.startsWith('/bengkel')) return 'bengkel';
      if (path.startsWith('/kafe') || path.startsWith('/cafe')) return 'cafe';
      if (path.startsWith('/retail') || path.startsWith('/grosir')) return 'retail';
      if (path.startsWith('/laundry')) return 'laundry';
      if (path.startsWith('/rental')) return 'rental';

      const params = new URLSearchParams(window.location.search);
      const vert = params.get('vertical')?.toLowerCase();
      if (vert === 'bengkel') return 'bengkel';
      if (vert === 'retail' || vert === 'grosir') return 'retail';
      if (vert === 'laundry') return 'laundry';
      if (vert === 'rental') return 'rental';
      if (vert === 'cafe' || vert === 'coffee' || vert === 'kafe') return 'cafe';
    }
    return 'bengkel';
  };

  const [activeVertical, setActiveVertical] = useState<VerticalId>(resolveInitialVertical);

  useEffect(() => {
    if (initialVertical) {
      setActiveVertical(initialVertical);
    }
  }, [initialVertical]);

  const currentVertical =
    VERTICAL_LANDING_ITEMS.find(v => v.id === activeVertical) || VERTICAL_LANDING_ITEMS[0];
  const isBengkelLanding = activeVertical === 'bengkel';
  const [selectedVerticalForRegister, setSelectedVerticalForRegister] = useState<string>(
    () => currentVertical.wizardType
  );

  // Keep register vertical synced & update dynamic page title + Meta Pixel UTM capture
  useEffect(() => {
    setSelectedVerticalForRegister(currentVertical.wizardType);
    if (typeof document !== 'undefined') {
      const titleMap: Record<VerticalId, string> = {
        bengkel: 'CodeNusa POS — Aplikasi Kasir Bengkel, SPK Digital, Komisi Mekanik & WhatsApp Otomatis',
        cafe: 'CodeNusa POS — Aplikasi Kasir Kafe & Resto, KDS Dapur & Resep HPP Otomatis',
        retail: 'CodeNusa POS — Aplikasi Kasir Toko Grosir, Barcode Cepat & Multi-Satuan',
        laundry: 'CodeNusa POS — Aplikasi Kasir Laundry Kiloan, Rak Simpan & WA Notif',
        rental: 'CodeNusa POS — Aplikasi Manajemen Sewa Busana Adat, Kalender & Deposit'
      };
      document.title = titleMap[activeVertical];
    }
  }, [activeVertical, currentVertical.wizardType]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const utmSource = sp.get('utm_source');
    const utmCampaign = sp.get('utm_campaign');
    const utmMedium = sp.get('utm_medium');
    const fbclid = sp.get('fbclid');
    if (utmSource) localStorage.setItem('cp_utm_source', utmSource);
    if (utmCampaign) localStorage.setItem('cp_utm_campaign', utmCampaign);
    if (utmMedium) localStorage.setItem('cp_utm_medium', utmMedium);
    if (fbclid) localStorage.setItem('cp_fbclid', fbclid);
    try {
      if ((window as any).fbq) {
        (window as any).fbq('track', 'PageView');
      }
    } catch {}

    const handleScroll = () => {
      setShowStickyMobileBar(window.scrollY > 360);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const handleSelectVertical = (vId: VerticalId) => {
    setActiveVertical(vId);
    setVerticalMenuOpen(false);
    setOpenFaqIdx(0);
    const matched = VERTICAL_LANDING_ITEMS.find(v => v.id === vId);
    if (matched) {
      setSelectedVerticalForRegister(matched.wizardType);
    }
    const solIdx = INDUSTRY_SOLUTIONS.findIndex(s => s.id === vId);
    if (solIdx >= 0) setActiveSolutionIndex(solIdx);
    if (typeof window !== 'undefined' && window.history) {
      const url = new URL(window.location.href);
      if (posContext?.token) {
        url.pathname = '/landing';
        url.searchParams.set('vertical', vId);
      } else {
        const routeMap: Record<VerticalId, string> = {
          bengkel: '/bengkel',
          cafe: '/kafe',
          retail: '/retail',
          laundry: '/laundry',
          rental: '/rental'
        };
        url.pathname = routeMap[vId];
        url.searchParams.delete('vertical');
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleOpenRegisterWithVertical = (wizardType: string, planCode = 'GROWTH') => {
    try {
      if (typeof window !== 'undefined' && (window as any).fbq) {
        (window as any).fbq('track', 'InitiateCheckout', {
          content_name: wizardType,
          content_category: planCode
        });
      }
    } catch {}
    setSelectedVerticalForRegister(wizardType);
    setSelectedPlanCode(planCode);
    setIsRegisterOpen(true);
  };

  // Interactive Cafe Simulator State (shown when user switches to non-Bengkel verticals)
  const [simulatedTable, setSimulatedTable] = useState('Meja 04');
  const [simulatedCart, setSimulatedCart] = useState<CartItem[]>([
    { id: 1, name: 'Tori Paitan Ramen', price: 48000, qty: 2, category: 'Ramen' },
    { id: 3, name: 'Matcha Latte Ice', price: 28000, qty: 1, category: 'Drink' }
  ]);
  const [qrisModalOpen, setQrisModalOpen] = useState(false);
  const [kdsTickets, setKdsTickets] = useState([
    { id: 'TKT-041', table: 'Meja 08', elapsed: '04:12 m', items: ['1x Spicy Miso Ramen (Extra Nori)', '1x Gyoza Panggang (5 pcs)'], status: 'Pending' },
    { id: 'TKT-042', table: 'Meja 04', elapsed: '09:45 m', items: ['2x Tori Paitan Ramen', '1x Matcha Latte Ice'], status: 'Cooking' },
    { id: 'TKT-040', table: 'Meja 02', elapsed: '14:20 m', items: ['1x Shoyu Ramen Komplit', '2x Ocha Dingin'], status: 'Ready' }
  ]);

  const cartSubtotal = simulatedCart.reduce((acc, item) => acc + item.price * item.qty, 0);
  const cartTax = Math.round(cartSubtotal * 0.1);
  const cartTotal = cartSubtotal + cartTax;

  const handleAddToCart = (item: { id: number; name: string; price: number; category: string }) => {
    setSimulatedCart(prev => {
      const existing = prev.find(i => i.id === item.id);
      if (existing) return prev.map(i => (i.id === item.id ? { ...i, qty: i.qty + 1 } : i));
      return [...prev, { ...item, qty: 1 }];
    });
  };

  const handleUpdateQty = (id: number, delta: number) => {
    setSimulatedCart(prev =>
      prev
        .map(item => {
          if (item.id === id) {
            const newQty = item.qty + delta;
            return newQty > 0 ? { ...item, qty: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const executeDemoLogin = async (username: string, password: string, displayName?: string, fallbackUser?: string) => {
    setDemoLoading(true);
    setDemoTarget(username);
    try {
      let res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      let data = await res.json();

      if (!res.ok && fallbackUser) {
        res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: fallbackUser, password })
        });
        data = await res.json();
      }

      if (res.ok && data.token && posContext?.login) {
        posContext.login(data.user, data.token, data.refreshToken);
        toast(`🎉 Berhasil masuk ke akun Demo ${displayName || username}! Menyiapkan kasir...`, 'success');
        setIsDemoModalOpen(false);
        window.location.href = data.user?.role === 'SUPERADMIN' ? '/platform-admin' : '/pos';
        return;
      }
      toast(data.error || 'Gagal masuk ke akun demo, silakan coba lagi.', 'error');
    } catch {
      toast('Terjadi gangguan koneksi saat memuat akun demo.', 'error');
    } finally {
      setDemoLoading(false);
      setDemoTarget(null);
    }
  };

  const handleLaunchCurrentVerticalDemo = () => {
    const acc = DEMO_ACCOUNTS.find(a => a.id === activeVertical) || DEMO_ACCOUNTS[0];
    executeDemoLogin(acc.username, acc.password, acc.name, acc.fallbackUser);
  };

  const supportWaConsultUrl = buildSupportWaUrl(
    isBengkelLanding
      ? 'Halo Tim CodeNusa, saya pemilik bengkel dan ingin konsultasi / dibantu import master sparepart uji coba 14 hari.'
      : `Halo Tim CodeNusa, saya ingin konsultasi uji coba 14 hari untuk usaha ${currentVertical.label}.`
  );

  // Pricing Plans (Synced with QuotaService & FeatureService)
  const pricingPlans = isBengkelLanding
    ? [
        {
          code: 'STARTER',
          name: 'Starter — Bengkel Mandiri',
          description: 'Pas untuk bengkel motor/mobil 1–3 pit dengan SPK digital & stok sparepart rapi.',
          priceMonthly: 79000,
          priceYearly: 65000,
          dailyText: 'Rp 2.100/hari',
          badge: null,
          features: [
            '1 Cabang Bengkel • Hingga 5 Akun (Kasir & Mekanik)',
            'Maksimal 500 SKU Sparepart & Master Jasa',
            'SPK Digital & Papan Antrean Pit Mekanik',
            '3-Tier Harga Terkunci Server (Umum, Mitra, Grosir)',
            'Riwayat Servis via Plat Nomor + CRM & Voucher',
            'Buku Kas Harian, Pajak Default 0% & Z-Report Shift',
            'Cetak Struk Thermal 58/80mm (Bluetooth/USB)'
          ]
        },
        {
          code: 'GROWTH',
          name: 'Growth — Bengkel Ramai',
          description: 'Paling untung untuk bengkel aktif dengan WA otomatis ganti oli & komisi montir.',
          priceMonthly: 165000,
          priceYearly: 137000,
          dailyText: 'Rp 4.500/hari',
          badge: 'Paling Banyak Dipilih',
          features: [
            'Hingga 2 Cabang • 5+ Akun Kasir, SA & Mekanik',
            'Maksimal 2.000 SKU Sparepart & HPP Moving Average',
            'WhatsApp Gateway Otomatis (5 Skenario + Auto-Reminder Oli)',
            'Komisi Mekanik Otomatis, Leaderboard & Payout Anti-Overpay',
            'Absensi GPS & Selfie Mekanik / Staf',
            'Kas Digital QRIS & Transfer Terpisah dari Laci Tunai',
            'Semua Fitur di Paket Starter'
          ]
        },
        {
          code: 'BUSINESS',
          name: 'Business — Bengkel & Fleet B2B',
          description: 'Solusi lengkap bengkel besar & multi-cabang dengan SKU unlimited & tagihan korporat.',
          priceMonthly: 299000,
          priceYearly: 249000,
          dailyText: 'Rp 8.300/hari',
          badge: 'Multi-Cabang & B2B',
          features: [
            'Hingga 5 Cabang • 20 Akun Mekanik, Gudang & Manajer',
            'SKU Sparepart Tanpa Batas (Unlimited)',
            'Invoice B2B Fleet PDF A4 Berkop Surat + Kirim WA 1-Klik',
            'Gudang Sparepart, Defecta & Faktur Supplier (Hutang AP)',
            'Penggajian (Payroll), Slip Gaji & Kasbon Mekanik',
            'Laporan P&L Akuntansi Zero-Variance & Audit Log',
            'Semua Fitur di Paket Growth'
          ]
        }
      ]
    : [
        {
          code: 'STARTER',
          name: 'Starter (UMKM)',
          description: 'Ideal untuk kedai kopi, warung makan, toko, atau jasa pemula.',
          priceMonthly: 79000,
          priceYearly: 65000,
          dailyText: 'Rp 2.100/hari',
          badge: null,
          features: [
            '1 Outlet / Cabang Toko',
            '1 Akun Kasir Utama',
            'Maksimal 50 Menu / Produk',
            'POS Kasir Cepat & Offline-First',
            'Layar Antrean Dapur & Bar (KDS) / Kanban',
            'Buku Kas Harian & Z-Report Shift',
            'Cetak Struk Thermal Bluetooth/USB'
          ]
        },
        {
          code: 'GROWTH',
          name: 'Growth (Berkembang)',
          description: 'Paling diminati untuk usaha ramai dengan stok HPP, absensi & WhatsApp Gateway.',
          priceMonthly: 165000,
          priceYearly: 137000,
          dailyText: 'Rp 4.500/hari',
          badge: 'Paling Banyak Dipilih',
          features: [
            'Hingga 2 Outlet / Cabang',
            '5 Akun Staf Kasir & Operasional',
            'Resep Bahan Baku & HPP Otomatis',
            'WhatsApp Gateway Notifikasi Pelanggan',
            'Absensi GPS & Selfie Karyawan',
            'CRM Poin Loyalitas & Voucher',
            'Dynamic QRIS Kasir Terintegrasi'
          ]
        },
        {
          code: 'BUSINESS',
          name: 'Business (Lengkap)',
          description: 'Solusi lengkap multi-cabang dengan gudang terpusat, payroll & piutang.',
          priceMonthly: 299000,
          priceYearly: 249000,
          dailyText: 'Rp 8.300/hari',
          badge: 'Multi-Cabang',
          features: [
            'Hingga 5 Outlet / Cabang',
            '20 Akun Pengguna & Manajer',
            'Gudang Pusat (Central Warehouse)',
            'Penggajian (Payroll) & Slip Gaji',
            'Kasbon & Cicilan Karyawan',
            'Bagi Hasil & Komisi Penjualan',
            'Manajemen Hutang Piutang Supplier'
          ]
        }
      ];

  const activeFaqs = isBengkelLanding ? BENGKEL_FAQS : GENERAL_FAQS;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 font-sans selection:bg-orange-500 selection:text-white overflow-x-hidden pb-20 md:pb-0">
      {/* ─── 1. ANNOUNCEMENT BAR & CLEAN STICKY NAVBAR ─────────────────────── */}
      <div
        className={`text-white text-xs py-2.5 px-4 text-center font-semibold flex flex-wrap items-center justify-center gap-2 ${
          isBengkelLanding
            ? 'bg-gradient-to-r from-slate-950 via-orange-950 to-slate-950 border-b border-orange-500/30'
            : 'bg-gradient-to-r from-indigo-700 via-indigo-600 to-purple-700'
        }`}
      >
        <Sparkles size={14} className="text-amber-400 shrink-0" />
        <span>
          {isBengkelLanding
            ? 'Promo Peluncuran Bengkel: Uji Coba 14 Hari Penuh + Gratis Bantu Import Master Sparepart (20 Bengkel Pertama)'
            : 'Solusi POS & Operasional Multi-UMKM: Uji coba gratis 14 hari penuh tanpa kartu kredit!'}
        </span>
        <button
          type="button"
          onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
          className="underline font-extrabold text-amber-300 hover:text-white transition-colors cursor-pointer"
        >
          Klaim Sekarang &rarr;
        </button>
      </div>

      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-18 sm:h-20 flex items-center justify-between gap-3">
          {/* Brand Logo */}
          <div
            className="flex items-center gap-3 cursor-pointer shrink-0"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-md ${
                isBengkelLanding
                  ? 'bg-gradient-to-br from-slate-900 to-slate-800 border border-orange-500/40'
                  : 'bg-indigo-600 shadow-indigo-600/25'
              }`}
            >
              {isBengkelLanding ? <Wrench className="w-5 h-5 text-orange-400" /> : <Store className="w-5 h-5" />}
            </div>
            <div>
              <span className="text-lg sm:text-xl font-black tracking-tight text-slate-900 flex items-center gap-1.5">
                CODENUSA{' '}
                <span className={isBengkelLanding ? 'text-orange-600 font-extrabold' : 'text-indigo-600 font-extrabold'}>
                  POS
                </span>
              </span>
              <span className="text-[10px] text-slate-500 font-bold tracking-wide block -mt-1">
                {isBengkelLanding ? 'Edisi Bengkel Motor & Mobil' : `Edisi ${currentVertical.label}`}
              </span>
            </div>
          </div>

          {/* Focused 4-Link Navigation + Compact Vertical Switcher */}
          <nav className="hidden lg:flex items-center gap-6 text-sm font-semibold text-slate-600">
            {isBengkelLanding ? (
              <>
                <a href="#whatsapp-otomatis" className="hover:text-orange-600 transition-colors">
                  WA Otomatis
                </a>
                <a href="#simulator" className="hover:text-orange-600 transition-colors">
                  Simulasi SPK
                </a>
                <a href="#roi" className="hover:text-orange-600 transition-colors">
                  Hitung ROI
                </a>
                <a href="#pricing" className="hover:text-orange-600 transition-colors">
                  Harga
                </a>
              </>
            ) : (
              <>
                <a href="#solusi" className="hover:text-indigo-600 transition-colors">
                  Solusi Industri
                </a>
                <a href="#simulator" className="hover:text-indigo-600 transition-colors">
                  Simulasi POS
                </a>
                <a href="#pricing" className="hover:text-indigo-600 transition-colors">
                  Harga Paket
                </a>
                <a href="#faq" className="hover:text-indigo-600 transition-colors">
                  FAQ
                </a>
              </>
            )}

            {/* Compact Vertical Switcher Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setVerticalMenuOpen(o => !o)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                <span>Bisnis Lain</span>
                <ChevronDown size={14} className={`transition-transform ${verticalMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {verticalMenuOpen && (
                <div className="absolute right-0 mt-2 w-60 bg-white rounded-2xl border border-slate-200 shadow-xl p-2 z-50">
                  {VERTICAL_LANDING_ITEMS.map(item => {
                    const IconComp = item.badgeIcon;
                    const selected = item.id === activeVertical;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectVertical(item.id)}
                        className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-left text-xs transition-colors cursor-pointer ${
                          selected ? 'bg-slate-900 text-white font-bold' : 'hover:bg-slate-100 text-slate-700 font-semibold'
                        }`}
                      >
                        <IconComp size={15} className={selected ? 'text-orange-400' : 'text-slate-500'} />
                        <div className="min-w-0">
                          <div className="truncate">{item.label}</div>
                          <div className={`text-[10px] truncate ${selected ? 'text-slate-300' : 'text-slate-400'}`}>
                            {item.sublabel}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>

          {/* Action Buttons (Only 2 Clean Actions) */}
          <div className="flex items-center gap-2.5">
            {posContext?.token && posContext?.user ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    window.location.href = '/pos';
                  }}
                  className="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 shadow-sm transition-all cursor-pointer"
                >
                  Buka Kasir &rarr;
                </button>
                <button
                  type="button"
                  onClick={() => posContext.logout()}
                  className="px-2.5 py-2 rounded-xl text-xs font-bold text-rose-600 hover:bg-rose-50 transition-all cursor-pointer"
                >
                  Keluar
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  className="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold text-slate-700 hover:text-slate-950 hover:bg-slate-100 transition-all cursor-pointer"
                >
                  Masuk
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
                  className={`flex items-center gap-1.5 px-4 sm:px-5 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold shadow-md transition-all active:scale-95 cursor-pointer ${
                    isBengkelLanding
                      ? 'bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-slate-950 shadow-orange-500/20'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-indigo-600/20'
                  }`}
                >
                  <span>Coba Gratis 14 Hari</span>
                  <ArrowRight size={14} />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* ─── 2. HERO SECTION (FOCUSED, ZERO CLUTTER, DUAL-DEVICE VISUAL) ──── */}
      <section className="relative overflow-hidden bg-gradient-to-br from-[#090D16] via-[#0F172A] to-[#161F33] text-white pt-10 pb-16 sm:pt-16 sm:pb-24">
        {/* Technical Grid & Glow */}
        <div
          className={`absolute top-0 left-1/4 w-[28rem] h-[28rem] ${currentVertical.theme.glowColor} rounded-full blur-3xl pointer-events-none -translate-y-1/2`}
        />
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none translate-y-1/2" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          {/* Compact Mobile Vertical Switcher */}
          <div className="flex lg:hidden items-center justify-center gap-1.5 overflow-x-auto pb-6">
            {VERTICAL_LANDING_ITEMS.map(item => {
              const IconComp = item.badgeIcon;
              const isSelected = activeVertical === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectVertical(item.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap border transition-all cursor-pointer ${
                    isSelected
                      ? `${item.theme.accentBg} ${item.theme.accentText} ${item.theme.accentBorder}`
                      : 'bg-slate-900/70 text-slate-300 border-slate-700/70'
                  }`}
                >
                  <IconComp size={13} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Copywriting — Single Clear Value Prop + 2 Clean CTAs */}
            <div className="lg:col-span-6 text-center lg:text-left">
              <div
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-xs font-extrabold backdrop-blur-md mb-5 ${currentVertical.theme.pillBg}`}
              >
                {React.createElement(currentVertical.badgeIcon, {
                  size: 14,
                  className: currentVertical.theme.accentText
                })}
                <span>{currentVertical.badge}</span>
              </div>

              <h1 className="text-3xl sm:text-5xl lg:text-[3.05rem] font-black tracking-tight text-white leading-[1.13] mb-5">
                {currentVertical.title}
              </h1>

              <p className="text-sm sm:text-lg text-slate-300 leading-relaxed mb-8 max-w-xl mx-auto lg:mx-0">
                {currentVertical.subtitle}
              </p>

              {/* 2 Clear Competing-Free CTAs */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center lg:justify-start gap-3.5 mb-6">
                <button
                  type="button"
                  onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
                  className={`flex items-center justify-center gap-2.5 px-7 py-4 rounded-2xl text-sm sm:text-base font-black shadow-xl transition-all hover:scale-[1.02] active:scale-95 cursor-pointer bg-gradient-to-r ${currentVertical.theme.btnGradient}`}
                >
                  <span>{currentVertical.ctaText}</span>
                  <ArrowRight size={18} />
                </button>

                <button
                  type="button"
                  onClick={handleLaunchCurrentVerticalDemo}
                  disabled={demoLoading}
                  className="flex items-center justify-center gap-2 px-6 py-4 rounded-2xl text-sm sm:text-base font-bold text-white bg-white/10 hover:bg-white/15 border border-white/20 backdrop-blur-md transition-all active:scale-95 disabled:opacity-70 cursor-pointer"
                >
                  <Zap size={17} className="text-amber-400 fill-amber-400" />
                  <span>
                    {demoLoading ? `Menyiapkan ${currentVertical.label}...` : `Coba Demo ${currentVertical.label} (1-Klik)`}
                  </span>
                </button>
              </div>

              {/* Honest Concrete Capabilities Strip */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-x-5 gap-y-2 text-xs text-slate-300 font-semibold">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  Tanpa Kartu Kredit
                </span>
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  {isBengkelLanding ? 'Pajak Default 0% (Bisa Diatur)' : currentVertical.rating}
                </span>
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  {currentVertical.offlineStatus}
                </span>
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
                  Data Terisolasi &amp; Backup Mandiri
                </span>
              </div>
            </div>

            {/* Right Dual-Device Visual: Tablet POS + Floating WA Customer Notification */}
            <div className="lg:col-span-6">
              <div className="relative mx-auto max-w-lg lg:max-w-none">
                <div className="relative rounded-3xl p-3 sm:p-4 bg-slate-900/95 border border-slate-700/80 shadow-2xl">
                  {/* Tablet Top Bar */}
                  <div className="flex items-center justify-between px-3 py-1.5 bg-slate-950/70 rounded-t-2xl border-b border-slate-800 text-[11px] text-slate-400 mb-3">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                      <span className="font-mono text-white text-[10px]">
                        CodeNusa POS • {currentVertical.label}
                      </span>
                    </div>
                    <span className="text-[10px] text-emerald-400 font-bold">Offline-Ready ⚡</span>
                  </div>

                  {/* Mockup Screen Body */}
                  <div className="bg-slate-950/90 rounded-2xl p-4 sm:p-5 border border-slate-800/80 text-left">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3 gap-2">
                      <div>
                        <div className="text-[11px] font-bold text-slate-400">
                          {currentVertical.mockup.screenTitle}
                        </div>
                        <div className="text-base font-black text-white flex flex-wrap items-center gap-2">
                          <span>{currentVertical.mockup.orderNumber}</span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${currentVertical.mockup.statusBadgeColor}`}
                          >
                            {currentVertical.mockup.statusBadge}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[10px] text-slate-500 uppercase font-semibold">
                          {currentVertical.mockup.infoLabel}
                        </div>
                        <div className="text-xs font-bold text-slate-200">{currentVertical.mockup.infoValue}</div>
                      </div>
                    </div>

                    <div className="mb-3">
                      <span className="inline-block text-[11px] px-2.5 py-0.5 rounded-md bg-slate-800 text-slate-300 font-semibold">
                        {currentVertical.mockup.tagPill}
                      </span>
                    </div>

                    <div className="space-y-2 mb-4">
                      {currentVertical.mockup.items.map((item, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/90 border border-slate-800/70 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-100 truncate">{item.name}</div>
                            {item.tag && <div className="text-[10px] text-slate-400">{item.tag}</div>}
                          </div>
                          <div className="text-right pl-3 shrink-0">
                            <span className="text-slate-400 mr-2 text-[11px]">{item.qty}</span>
                            <span className="font-mono font-bold text-white">{item.price}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="pt-3 border-t border-slate-800 space-y-1.5 text-xs mb-4">
                      <div className="flex justify-between text-slate-400">
                        <span>Subtotal</span>
                        <span className="font-mono">{currentVertical.mockup.subtotal}</span>
                      </div>
                      {currentVertical.mockup.taxOrDeposit && (
                        <div className="flex justify-between text-amber-300 text-[11px] font-semibold">
                          <span>{currentVertical.mockup.taxOrDeposit}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-sm font-black text-white pt-1.5 border-t border-slate-800/60">
                        <span>Total Tagihan</span>
                        <span className="font-mono text-emerald-400">{currentVertical.mockup.total}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
                      className={`w-full py-2.5 rounded-xl text-xs font-black shadow-md transition-all active:scale-95 cursor-pointer ${currentVertical.mockup.actionButtonColor}`}
                    >
                      {currentVertical.mockup.actionButtonText}
                    </button>

                    <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-slate-800/60">
                      {currentVertical.mockup.chips.map((chip, ci) => (
                        <span
                          key={ci}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-slate-800/80 text-slate-300 border border-slate-700/60"
                        >
                          ✓ {chip}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Floating WhatsApp Notification Bubble Overlay (Bengkel Flagship Differentiator!) */}
                  {isBengkelLanding && (
                    <div className="mt-3 sm:mt-0 sm:absolute sm:-bottom-7 sm:-right-4 max-w-xs bg-[#DCF8C6] text-slate-900 rounded-2xl p-3 border-2 border-emerald-500/80 shadow-2xl text-left">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="inline-flex items-center gap-1.5 text-[10px] font-black text-emerald-900">
                          <MessageCircle size={12} className="text-emerald-700 fill-emerald-600/20" />
                          WA Pelanggan • Otomatis Terkirim
                        </span>
                        <span className="text-[10px] text-slate-500 font-semibold flex items-center gap-0.5">
                          10:02 <CheckCheck size={12} className="text-sky-600" />
                        </span>
                      </div>
                      <p className="text-[11px] leading-snug text-slate-800">
                        Halo <strong>Pak Hendra</strong>, servis <strong>Vario 160 (DD 4512 AB)</strong> sudah{' '}
                        <strong>SELESAI</strong> (Rp 188.000). Lihat Nota Digital:{' '}
                        <span className="text-emerald-800 underline font-mono">codenusa.id/invoice/spk/...</span>
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── 3. PAIN VS SOLUSI BENGKEL (ATAU SOLUSI INDUSTRI NON-BENGKEL) ──── */}
      {isBengkelLanding ? (
        <section id="solusi" className="py-20 bg-white border-b border-slate-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-14">
              <span className="px-3.5 py-1 bg-orange-50 text-orange-700 border border-orange-200 rounded-full text-xs font-extrabold uppercase tracking-wider">
                Kenapa Pemilik Bengkel Pindah ke CodeNusa
              </span>
              <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-3">
                Tutup 6 Sumber Kebocoran Paling Sering di Bengkel
              </h2>
              <p className="text-sm sm:text-base text-slate-500">
                Dari sparepart yang tidak tercatat, salah hitung komisi mekanik, sampai pelanggan yang lupa balik ganti oli — semuanya dikunci otomatis dalam satu sistem.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {BENGKEL_BEFORE_AFTER.map(item => (
                <div
                  key={item.id}
                  className="bg-[#F8FAFC] rounded-3xl border border-slate-200 p-6 flex flex-col justify-between hover:border-orange-300 hover:shadow-md transition-all text-left"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4">
                      <span className="text-xs font-black text-slate-900">{item.category}</span>
                      <span className="text-[10px] font-extrabold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {item.impactTag}
                      </span>
                    </div>

                    <div className="p-3 rounded-2xl bg-rose-50/70 border border-rose-200/70 mb-3">
                      <div className="text-[10px] font-black uppercase text-rose-700 mb-1">
                        ✕ Bengkel Manual / Kasir Biasa
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">{item.before}</p>
                    </div>

                    <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                      <div className="text-[10px] font-black uppercase text-emerald-700 mb-1">
                        ✓ Otomatis di CodeNusa Bengkel
                      </div>
                      <p className="text-xs text-slate-800 font-semibold leading-relaxed">{item.after}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <section id="solusi" className="py-20 bg-white border-y border-slate-100">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-14">
              <span className="px-3 py-1 bg-indigo-50 text-indigo-700 rounded-full text-xs font-bold uppercase tracking-wider">
                Ekosistem Terintegrasi Multi-UMKM
              </span>
              <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-3">
                Solusi Lengkap untuk 5 Industri Usaha UMKM
              </h2>
              <p className="text-sm sm:text-base text-slate-500">
                Modul operasional khusus yang menjawab kebutuhan spesifik bisnis Anda tanpa kompromi.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-5 space-y-3">
                {INDUSTRY_SOLUTIONS.map((sol, index) => {
                  const IconComponent = sol.icon;
                  const isActive = activeSolutionIndex === index;
                  return (
                    <div
                      key={sol.id}
                      onClick={() => setActiveSolutionIndex(index)}
                      className={`p-5 rounded-3xl border transition-all cursor-pointer text-left ${
                        isActive
                          ? 'border-indigo-600 bg-indigo-50/50 shadow-sm ring-1 ring-indigo-500/20'
                          : 'border-slate-200/80 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <div className="flex items-start gap-3.5">
                        <div
                          className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
                            isActive ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          <IconComponent size={20} />
                        </div>
                        <div>
                          <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full ${sol.badgeTone}`}>
                            {sol.badge}
                          </span>
                          <h3 className="text-base font-bold text-slate-900 mt-1.5 mb-1">{sol.title}</h3>
                          <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">{sol.description}</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="lg:col-span-7">
                {(() => {
                  const activeSol = INDUSTRY_SOLUTIONS[activeSolutionIndex] || INDUSTRY_SOLUTIONS[0];
                  const ActiveIcon = activeSol.icon;
                  return (
                    <div className="bg-slate-50 rounded-[2.5rem] border border-slate-200/80 p-6 sm:p-8 text-left">
                      <div className="flex items-center gap-3 mb-4">
                        <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center">
                          <ActiveIcon size={24} />
                        </div>
                        <div>
                          <span className={`text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full ${activeSol.badgeTone}`}>
                            {activeSol.badge}
                          </span>
                          <h3 className="text-xl sm:text-2xl font-black text-slate-900 mt-1">{activeSol.title}</h3>
                        </div>
                      </div>
                      <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-6">{activeSol.description}</p>
                      <div className="space-y-3 pt-4 border-t border-slate-200">
                        {activeSol.points.map((pt, idx) => (
                          <div key={idx} className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-700">
                            <Check size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                            <span>{pt}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-8 pt-6 border-t border-slate-200 flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleOpenRegisterWithVertical(activeSol.wizardType)}
                          className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer"
                        >
                          <span>Coba Gratis untuk {activeSol.title.split(',')[0]}</span>
                          <ArrowRight size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ─── 4. SPOTLIGHT WHATSAPP GATEWAY BENGKEL (5 SKENARIO INTERAKTIF) ─── */}
      {isBengkelLanding && (
        <BengkelWhatsAppShowcase
          onStartTrial={() => handleOpenRegisterWithVertical('bengkel', 'GROWTH')}
        />
      )}

      {/* ─── 5. SIMULATOR LIVE INTERAKTIF (100% SADAR-VERTIKAL) ─────────────── */}
      {isBengkelLanding ? (
        <BengkelInteractiveSimulator />
      ) : (
        <section id="simulator" className="py-20 bg-white border-y border-slate-100">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <span className="px-3 py-1 bg-indigo-50 text-indigo-700 rounded-full text-xs font-bold uppercase tracking-wider">
                Uji Coba Langsung di Browser
              </span>
              <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-2">
                Rasakan Kemudahan Aplikasi Kasir Ini
              </h2>
              <p className="text-sm sm:text-base text-slate-500">
                Klik menu di bawah atau ganti tab untuk melihat alur kasir, layar dapur KDS, resep HPP, dan Z-Report secara real-time.
              </p>
            </div>

            <div className="flex items-center justify-center gap-1.5 p-1.5 bg-slate-100 rounded-2xl max-w-xl mx-auto mb-8 overflow-x-auto">
              {[
                { id: 'pos', label: 'Kasir POS', icon: Store },
                { id: 'kds', label: 'Layar Dapur (KDS)', icon: ChefHat },
                { id: 'warehouse', label: 'Resep HPP & Stok', icon: Package },
                { id: 'analytics', label: 'Laporan Kasir', icon: BarChart3 }
              ].map(t => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveCafeTab(t.id as any)}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                    activeCafeTab === t.id ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <t.icon size={15} />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            <div className="bg-[#F8FAFC] rounded-[2.5rem] border border-slate-200/80 shadow-md p-6 sm:p-8 min-h-[420px]">
              {activeCafeTab === 'pos' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-left">
                  <div className="lg:col-span-2 space-y-4">
                    <div className="flex justify-between items-center">
                      <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-lg">
                        Simulasi Menu Kafe
                      </span>
                      <select
                        value={simulatedTable}
                        onChange={e => setSimulatedTable(e.target.value)}
                        className="text-xs font-bold bg-white border border-slate-200 rounded-lg px-2.5 py-1"
                      >
                        <option>Meja 04</option>
                        <option>Meja 08</option>
                        <option>Takeaway</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        { id: 1, name: 'Tori Paitan Ramen', price: 48000, category: 'Ramen', stock: '42 porsi' },
                        { id: 2, name: 'Spicy Miso Ramen', price: 52000, category: 'Ramen', stock: '28 porsi' },
                        { id: 3, name: 'Matcha Latte Ice', price: 28000, category: 'Drink', stock: '65 cup' }
                      ].map(m => (
                        <div
                          key={m.id}
                          onClick={() => handleAddToCart(m)}
                          className="p-3.5 bg-white hover:bg-indigo-50/40 rounded-2xl border border-slate-200/80 hover:border-indigo-300 transition-all cursor-pointer shadow-xs"
                        >
                          <div className="text-xs font-bold text-slate-800">{m.name}</div>
                          <div className="text-xs text-indigo-600 font-black mt-1">
                            Rp {m.price.toLocaleString('id-ID')}
                          </div>
                          <div className="text-[10px] text-slate-400 mt-2 flex justify-between">
                            <span>Stok: {m.stock}</span>
                            <span className="text-indigo-600 font-bold">+ Tambah</span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="p-3 bg-indigo-50/60 border border-indigo-100 rounded-xl text-xs text-slate-600 flex items-center justify-between">
                      <span>💡 Klik menu di atas untuk menambah pesanan ke kasir</span>
                      <button
                        type="button"
                        onClick={() => setSimulatedCart([])}
                        className="text-slate-400 hover:text-rose-600 flex items-center gap-1 text-[11px] font-bold cursor-pointer"
                      >
                        <Trash2 size={13} /> Reset
                      </button>
                    </div>
                  </div>
                  <div className="p-4 bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
                    <div>
                      <div className="flex justify-between items-center pb-2.5 border-b border-slate-100">
                        <span className="text-xs font-bold text-slate-800">Pesanan Kasir</span>
                        <span className="text-[11px] px-2 py-0.5 bg-indigo-100 text-indigo-700 rounded-md font-bold">
                          {simulatedTable}
                        </span>
                      </div>
                      <div className="space-y-2 py-3 text-xs max-h-[160px] overflow-y-auto">
                        {simulatedCart.length === 0 ? (
                          <div className="text-center py-6 text-slate-400">Keranjang kosong</div>
                        ) : (
                          simulatedCart.map(item => (
                            <div key={item.id} className="flex justify-between items-center">
                              <div>
                                <div className="font-bold text-slate-900">{item.name}</div>
                                <div className="text-[10px] text-slate-400">
                                  Rp {item.price.toLocaleString('id-ID')}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQty(item.id, -1)}
                                  className="w-5 h-5 bg-slate-100 border border-slate-200 rounded flex items-center justify-center cursor-pointer"
                                >
                                  <Minus size={11} />
                                </button>
                                <span className="font-bold text-xs w-4 text-center">{item.qty}</span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateQty(item.id, 1)}
                                  className="w-5 h-5 bg-slate-100 border border-slate-200 rounded flex items-center justify-center cursor-pointer"
                                >
                                  <Plus size={11} />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                    <div className="pt-3 border-t border-slate-100 space-y-2">
                      <div className="flex justify-between text-xs text-slate-500">
                        <span>Pajak (10%)</span>
                        <span>Rp {cartTax.toLocaleString('id-ID')}</span>
                      </div>
                      <div className="flex justify-between text-sm font-black text-slate-900">
                        <span>Total</span>
                        <span className="text-indigo-600">Rp {cartTotal.toLocaleString('id-ID')}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setQrisModalOpen(true)}
                        disabled={simulatedCart.length === 0}
                        className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <CreditCard size={15} />
                        <span>Simulasi Bayar QRIS</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeCafeTab === 'kds' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-left">
                  {kdsTickets.map(ticket => (
                    <div
                      key={ticket.id}
                      className={`p-4 rounded-2xl border ${
                        ticket.status === 'Cooking'
                          ? 'bg-indigo-50/70 border-indigo-200'
                          : ticket.status === 'Pending'
                          ? 'bg-amber-50/70 border-amber-200'
                          : 'bg-emerald-50/70 border-emerald-200'
                      }`}
                    >
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-xs font-black text-slate-900">
                          {ticket.id} • {ticket.table}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 flex items-center gap-1">
                          <Clock size={12} /> {ticket.elapsed}
                        </span>
                      </div>
                      <div className="text-xs text-slate-700 space-y-1 mb-4">
                        {ticket.items.map((it, idx) => (
                          <div key={idx} className="font-semibold">
                            • {it}
                          </div>
                        ))}
                      </div>
                      {ticket.status === 'Pending' && (
                        <button
                          type="button"
                          onClick={() =>
                            setKdsTickets(prev =>
                              prev.map(t => (t.id === ticket.id ? { ...t, status: 'Cooking' } : t))
                            )
                          }
                          className="w-full py-2 bg-amber-500 text-white font-bold text-xs rounded-xl cursor-pointer"
                        >
                          Mulai Masak
                        </button>
                      )}
                      {ticket.status === 'Cooking' && (
                        <button
                          type="button"
                          onClick={() =>
                            setKdsTickets(prev =>
                              prev.map(t => (t.id === ticket.id ? { ...t, status: 'Ready' } : t))
                            )
                          }
                          className="w-full py-2 bg-emerald-600 text-white font-bold text-xs rounded-xl cursor-pointer"
                        >
                          Siap Saji (Ready)
                        </button>
                      )}
                      {ticket.status === 'Ready' && (
                        <div className="text-center py-2 bg-emerald-100 text-emerald-800 text-xs font-bold rounded-xl">
                          ✓ Siap Diantar
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {activeCafeTab === 'warehouse' && (
                <div className="space-y-4 text-left">
                  <div className="p-4 bg-white rounded-2xl border border-slate-200">
                    <div className="flex justify-between items-center mb-3">
                      <span className="text-xs font-bold text-slate-800">Komposisi Resep HPP: Tori Paitan Ramen</span>
                      <span className="text-xs font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded">
                        HPP: Rp 16.400 / Porsi
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <div className="font-bold">Mie Basah Ramen</div>
                        <div className="text-[11px] text-slate-400">120 gram (Rp 4.200)</div>
                      </div>
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <div className="font-bold">Kuah Kaldu Paitan</div>
                        <div className="text-[11px] text-slate-400">250 ml (Rp 7.500)</div>
                      </div>
                      <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                        <div className="font-bold">Chashu &amp; Telur</div>
                        <div className="text-[11px] text-slate-400">1 set (Rp 4.700)</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeCafeTab === 'analytics' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
                  <div className="p-4 bg-white rounded-2xl border border-slate-200">
                    <div className="text-xs text-slate-500">Total Omzet Shift</div>
                    <div className="text-lg font-black text-slate-900 mt-1">Rp 3.420.000</div>
                  </div>
                  <div className="p-4 bg-white rounded-2xl border border-slate-200">
                    <div className="text-xs text-slate-500">QRIS / Non-Tunai</div>
                    <div className="text-lg font-black text-slate-900 mt-1">Rp 2.150.000</div>
                  </div>
                  <div className="p-4 bg-white rounded-2xl border border-slate-200">
                    <div className="text-xs text-slate-500">Uang Fisik Laci</div>
                    <div className="text-lg font-black text-slate-900 mt-1">Rp 1.270.000</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ─── 6. KALKULATOR ROI BENGKEL ─────────────────────────────────────── */}
      {isBengkelLanding && (
        <BengkelRoiCalculator
          onStartTrial={() => handleOpenRegisterWithVertical('bengkel', 'GROWTH')}
        />
      )}

      {/* ─── 7. CARA MEMULAI 3 LANGKAH + HARDWARE NYATA ────────────────────── */}
      <section id="cara-kerja" className="py-16 bg-white border-t border-slate-200/70">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <span
              className={`px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider ${
                isBengkelLanding ? 'bg-orange-50 text-orange-700 border border-orange-200' : 'bg-indigo-50 text-indigo-700'
              }`}
            >
              Siap Jalan Dalam 60 Detik
            </span>
            <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-2">
              {isBengkelLanding
                ? 'Mulai Digitalisasi Bengkel Tanpa Ribet'
                : 'Mulai Uji Coba Tanpa Ribet dalam 3 Langkah'}
            </h2>
            <p className="text-sm text-slate-500">
              Tidak perlu beli mesin kasir khusus puluhan juta. Langsung pakai HP, tablet, atau laptop yang sudah ada.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12 text-left">
            {(isBengkelLanding
              ? [
                  {
                    n: '1',
                    title: 'Daftar Nama Bengkel (60 Detik)',
                    desc: 'Isi nama bengkel dan nomor WhatsApp Anda. Tanpa kartu kredit dan tanpa instalasi server rumit.'
                  },
                  {
                    n: '2',
                    title: 'Master Jasa, Sparepart & Pajak 0% Otomatis Siap',
                    desc: 'Sistem langsung mengisi contoh jasa servis, profil mekanik awal, dan pajak default 0% agar langsung bisa buat SPK.'
                  },
                  {
                    n: '3',
                    title: 'Buat SPK, Cetak Nota & Scan QR WhatsApp',
                    desc: 'Layani kendaraan via plat nomor, cetak struk thermal 58/80mm atau A4, dan aktifkan pengingat ganti oli otomatis.'
                  }
                ]
              : [
                  {
                    n: '1',
                    title: 'Daftar & Pilih Bidang Usaha',
                    desc: 'Masukkan nama usaha Anda dan pilih vertikal industri. Proses registrasi hanya 60 detik.'
                  },
                  {
                    n: '2',
                    title: 'Katalog & Modul Siap Otomatis',
                    desc: 'Sistem otomatis menyiapkan data produk contoh dan alur operasional sesuai industri Anda.'
                  },
                  {
                    n: '3',
                    title: 'Langsung Buka Kasir & Cetak Struk',
                    desc: 'Buka kasir di tablet, laptop, atau HP Anda, mulai transaksi pertama, dan sambungkan printer thermal.'
                  }
                ]
            ).map(step => (
              <div
                key={step.n}
                className="p-6 bg-[#F8FAFC] rounded-3xl border border-slate-200/80 shadow-xs hover:shadow-md transition-all"
              >
                <div
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center font-black text-lg mb-4 text-white ${
                    isBengkelLanding ? 'bg-slate-900 border border-orange-500/50 text-orange-400' : 'bg-indigo-600'
                  }`}
                >
                  {step.n}
                </div>
                <h3 className="text-base font-extrabold text-slate-900 mb-2">{step.title}</h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">{step.desc}</p>
              </div>
            ))}
          </div>

          {/* Hardware Grid (Vertical-Aware) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-10">
            {(isBengkelLanding
              ? [
                  { icon: Monitor, title: 'Tablet / PC Front Desk', desc: 'Buat SPK, stok sparepart & kasir' },
                  { icon: Smartphone, title: 'HP Android Mekanik', desc: 'Lihat pit tugas & klik Selesai' },
                  { icon: Printer, title: 'Thermal 58/80mm & A4', desc: 'Struk harian + Invoice B2B A4' },
                  { icon: ScanBarcode, title: 'Barcode Scanner Part', desc: 'Scan kode part cepat via USB/BT' }
                ]
              : [
                  { icon: Smartphone, title: 'HP Android & iPhone', desc: 'Untuk kasir keliling & staf' },
                  { icon: Monitor, title: 'Tablet iPad & Android', desc: 'Tampilan meja kasir estetik' },
                  { icon: Laptop, title: 'Laptop / PC Kasir', desc: 'Back-office & laporan pemilik' },
                  { icon: Printer, title: 'Printer Thermal 58/80mm', desc: 'Koneksi Bluetooth, USB & LAN' }
                ]
            ).map((hw, idx) => (
              <div
                key={idx}
                className="p-5 bg-white rounded-3xl border border-slate-200 text-center shadow-xs hover:border-orange-300 transition-all"
              >
                <hw.icon className={`w-8 h-8 mx-auto mb-2.5 ${isBengkelLanding ? 'text-orange-600' : 'text-indigo-600'}`} />
                <div className="text-sm font-extrabold text-slate-900">{hw.title}</div>
                <div className="text-[11px] text-slate-500 mt-1">{hw.desc}</div>
              </div>
            ))}
          </div>

          {/* Launch VIP Import Support Banner */}
          <div className="p-5 sm:p-6 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white rounded-3xl border border-slate-700 flex flex-col sm:flex-row items-center justify-between gap-4 text-left">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-orange-500/20 border border-orange-400/40 flex items-center justify-center text-orange-400 shrink-0">
                <HeartHandshake size={22} />
              </div>
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wider text-amber-300">
                  {isBengkelLanding ? 'Bonus Peluncuran • 20 Bengkel Pertama' : 'Bantuan Setup Gratis'}
                </div>
                <h4 className="text-sm sm:text-base font-black text-white mt-0.5">
                  {isBengkelLanding
                    ? 'Punya Ratusan Item Sparepart di Excel atau Nota? Tim Kami Bantu Import GRATIS!'
                    : 'Butuh Bantuan Memasukkan Daftar Produk & Menu Usaha Anda?'}
                </h4>
                <p className="text-xs text-slate-300 mt-0.5">
                  Kirim daftar sparepart/jasa Anda via WhatsApp — tim onboarding kami bantu siapkan sampai siap pakai.
                </p>
              </div>
            </div>
            <a
              href={supportWaConsultUrl}
              target="_blank"
              rel="noreferrer"
              className="px-5 py-3 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl text-xs font-black flex items-center gap-2 shrink-0 shadow-md transition-all"
            >
              <MessageCircle size={15} />
              <span>Konsultasi via WhatsApp</span>
            </a>
          </div>
        </div>
      </section>

      {/* ─── 8. PAKET HARGA TRANSPARAN & ANCHORING ─────────────────────────── */}
      <section id="pricing" className="py-20 bg-[#F8FAFC] border-t border-slate-200/70">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-10">
            <span
              className={`px-3.5 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider ${
                isBengkelLanding ? 'bg-orange-50 text-orange-700 border border-orange-200' : 'bg-indigo-50 text-indigo-700'
              }`}
            >
              Biaya Transparan • Mulai Rp 2.100 / Hari
            </span>
            <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-2">
              {isBengkelLanding
                ? 'Pilih Paket Sesuai Ukuran Bengkel Anda'
                : 'Paket Harga Bersahabat Tanpa Biaya Tersembunyi'}
            </h2>
            <p className="text-sm sm:text-base text-slate-500 mb-6">
              Semua paket dimulai dengan <strong>Uji Coba Gratis 14 Hari Penuh</strong>. Tidak ada biaya per transaksi atau potong komisi penjualan.
            </p>

            {/* Billing Cycle Toggle */}
            <div className="inline-flex items-center gap-2 p-1.5 bg-slate-200/80 rounded-2xl">
              <button
                type="button"
                onClick={() => setBillingCycle('MONTHLY')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  billingCycle === 'MONTHLY' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Bayar Bulanan
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('YEARLY')}
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  billingCycle === 'YEARLY' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600'
                }`}
              >
                <span>Bayar Tahunan</span>
                <span className="px-1.5 py-0.5 bg-amber-400 text-slate-950 rounded-full text-[10px] font-black">
                  Hemat 20%
                </span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
            {pricingPlans.map(plan => {
              const price = billingCycle === 'YEARLY' ? plan.priceYearly : plan.priceMonthly;
              const isPopular = plan.code === 'GROWTH';
              return (
                <div
                  key={plan.code}
                  className={`bg-white rounded-[2rem] p-6 sm:p-7 border transition-all flex flex-col justify-between text-left ${
                    isPopular
                      ? isBengkelLanding
                        ? 'border-orange-500 shadow-2xl shadow-orange-500/15 scale-[1.02] relative ring-2 ring-orange-500/20'
                        : 'border-indigo-600 shadow-xl shadow-indigo-600/10 scale-[1.02] relative ring-2 ring-indigo-600/20'
                      : 'border-slate-200 shadow-xs hover:shadow-md'
                  }`}
                >
                  {plan.badge && (
                    <div
                      className={`absolute -top-3.5 left-1/2 -translate-x-1/2 px-3.5 py-1 text-[10px] font-black uppercase rounded-full shadow-sm whitespace-nowrap ${
                        isPopular
                          ? isBengkelLanding
                            ? 'bg-orange-500 text-slate-950'
                            : 'bg-indigo-600 text-white'
                          : 'bg-slate-900 text-white'
                      }`}
                    >
                      {plan.badge}
                    </div>
                  )}

                  <div>
                    <h3 className="text-lg font-black text-slate-900">{plan.name}</h3>
                    <p className="text-xs text-slate-500 mt-1 min-h-[34px]">{plan.description}</p>

                    <div className="my-5 pb-5 border-b border-slate-100">
                      <div className="flex items-baseline gap-1">
                        <span className="text-3xl font-black text-slate-900 font-mono">
                          Rp {price.toLocaleString('id-ID')}
                        </span>
                        <span className="text-xs text-slate-500 font-semibold">/bulan</span>
                      </div>
                      <div className="text-[11px] font-bold mt-1 flex items-center justify-between">
                        <span className={isBengkelLanding ? 'text-orange-600' : 'text-indigo-600'}>
                          {billingCycle === 'YEARLY' ? `≈ ${plan.dailyText} • Ditagih tahunan` : 'Ditagih per bulan'}
                        </span>
                        {billingCycle === 'YEARLY' && (
                          <span className="text-slate-400 line-through font-mono">
                            Rp {plan.priceMonthly.toLocaleString('id-ID')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-2.5 text-xs text-slate-700 mb-6">
                      {plan.features.map((feat, idx) => (
                        <div key={idx} className="flex items-start gap-2">
                          <Check size={14} className="text-emerald-600 shrink-0 mt-0.5" />
                          <span className={feat.includes('WhatsApp Gateway') || feat.includes('Invoice B2B') ? 'font-bold text-slate-900' : ''}>
                            {feat}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType, plan.code)}
                    className={`w-full py-3.5 rounded-2xl text-xs font-extrabold transition-all active:scale-95 flex items-center justify-center gap-2 cursor-pointer ${
                      isPopular
                        ? isBengkelLanding
                          ? 'bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-slate-950 shadow-md shadow-orange-500/20'
                          : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md'
                        : 'bg-slate-900 hover:bg-slate-800 text-white'
                    }`}
                  >
                    <span>Mulai Uji Coba Gratis 14 Hari</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ─── 9. EKOSISTEM 5 INDUSTRI + FAQ KHUSUS VERTIKAL (ACCORDION) ─────── */}
      <section className="py-16 bg-white border-t border-slate-200/70">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-8">
            <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
              Ekosistem Multi-Industri CodeNusa
            </span>
            <h3 className="text-xl sm:text-2xl font-black text-slate-900 mt-1">
              Punya Lini Usaha Lain? Jelajahi 5 Vertikal Industri Siap Pakai
            </h3>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-14">
            {VERTICAL_LANDING_ITEMS.map(item => {
              const IconComp = item.badgeIcon;
              const isSelected = item.id === activeVertical;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    handleSelectVertical(item.id);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-slate-900 text-white border-slate-900 shadow-md'
                      : 'bg-[#F8FAFC] hover:bg-white border-slate-200 text-slate-800 hover:border-slate-300'
                  }`}
                >
                  <IconComp size={20} className={isSelected ? 'text-orange-400 mb-2' : 'text-slate-600 mb-2'} />
                  <div className="text-xs font-black">{item.label}</div>
                  <div className={`text-[10px] mt-0.5 ${isSelected ? 'text-slate-300' : 'text-slate-500'}`}>
                    {item.sublabel}
                  </div>
                </button>
              );
            })}
          </div>

          {/* FAQ Accordion */}
          <div id="faq" className="max-w-4xl mx-auto">
            <div className="text-center mb-8">
              <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-2">
                {isBengkelLanding
                  ? 'Pertanyaan yang Sering Ditanyakan Pemilik Bengkel'
                  : 'Pertanyaan Seputar Uji Coba CodeNusa POS'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500">
                Jawaban jujur &amp; teknis sebelum Anda memulai uji coba gratis 14 hari.
              </p>
            </div>

            <div className="space-y-3">
              {activeFaqs.map((faq, idx) => {
                const isOpen = openFaqIdx === idx;
                return (
                  <div
                    key={idx}
                    className="bg-[#F8FAFC] rounded-2xl border border-slate-200 overflow-hidden transition-all text-left"
                  >
                    <button
                      type="button"
                      onClick={() => setOpenFaqIdx(isOpen ? -1 : idx)}
                      className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left cursor-pointer hover:bg-slate-100/60"
                    >
                      <span className="text-xs sm:text-sm font-extrabold text-slate-900">{faq.q}</span>
                      <ChevronDown
                        size={17}
                        className={`text-slate-500 shrink-0 transition-transform ${isOpen ? 'rotate-180 text-orange-600' : ''}`}
                      />
                    </button>
                    {isOpen && (
                      <div className="px-5 pb-4 text-xs sm:text-sm text-slate-600 leading-relaxed border-t border-slate-200/70 pt-3 bg-white">
                        {faq.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* ─── 10. FINAL CONVERSION BANNER (100% SADAR-VERTIKAL) & FOOTER ────── */}
      <section
        className={`py-16 text-white text-center ${
          isBengkelLanding
            ? 'bg-gradient-to-br from-[#090D16] via-[#111827] to-[#1E293B] border-t border-orange-500/30'
            : 'bg-gradient-to-r from-indigo-700 via-indigo-600 to-purple-700'
        }`}
      >
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-2xl sm:text-4xl font-black tracking-tight mb-3">
            {isBengkelLanding
              ? 'Siap Bikin Bengkel Lebih Rapi, Anti-Bocor & Pelanggan Balik Ganti Oli Otomatis?'
              : `Siap Memajukan Operasional ${currentVertical.label} Anda?`}
          </h2>
          <p className="text-sm sm:text-base text-slate-300 max-w-xl mx-auto mb-8">
            {isBengkelLanding
              ? 'Coba gratis 14 hari penuh sekarang — tanpa kartu kredit, master jasa bengkel langsung siap, dan bisa langsung uji akun demo 1-klik.'
              : 'Uji coba gratis 14 hari penuh tanpa kartu kredit. Sistem langsung aktif dan siap dipakai hari ini.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5">
            <button
              type="button"
              onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
              className={`w-full sm:w-auto px-8 py-4 font-black text-sm sm:text-base rounded-2xl shadow-lg transition-all hover:scale-[1.02] active:scale-95 cursor-pointer ${
                isBengkelLanding
                  ? 'bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-slate-950'
                  : 'bg-white text-indigo-700 hover:bg-slate-50'
              }`}
            >
              Mulai Uji Coba Gratis 14 Hari
            </button>
            <button
              type="button"
              onClick={() => setIsDemoModalOpen(true)}
              disabled={demoLoading}
              className="w-full sm:w-auto px-6 py-4 bg-white/10 hover:bg-white/15 text-white font-bold text-sm sm:text-base rounded-2xl border border-white/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <Zap size={18} className="text-amber-400 fill-amber-400" />
              <span>Coba Akun Demo (5 Industri)</span>
            </button>
          </div>
        </div>
      </section>

      <footer className="py-10 bg-white border-t border-slate-200 text-slate-500 text-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-center md:text-left">
            <div className="w-7 h-7 rounded-lg bg-slate-900 flex items-center justify-center text-orange-400 font-black text-xs shrink-0">
              C
            </div>
            <span className="font-extrabold text-slate-900">CodeNusa POS</span>
            <span className="hidden sm:inline">&bull; Platform Kasir &amp; Operasional Bengkel &amp; Multi-UMKM Indonesia</span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4 font-semibold">
            <button
              type="button"
              onClick={() => setIsDemoModalOpen(true)}
              className="hover:text-slate-900 transition-colors cursor-pointer"
            >
              Akun Demo 5 Industri
            </button>
            <a
              href="/api/legal/privacy-policy"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 transition-colors inline-flex items-center gap-1"
            >
              <FileText size={12} /> Privasi (UU PDP)
            </a>
            <a
              href={supportWaConsultUrl}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-700 hover:text-emerald-800 font-bold"
            >
              CS WhatsApp
            </a>
            <span className="text-slate-400">&copy; 2026 CodeNusa POS</span>
          </div>
        </div>
      </footer>

      {/* ─── STICKY MOBILE CTA BAR (HIGH CONVERSION FOR ANDROID/HP ADS) ───── */}
      {showStickyMobileBar && (
        <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 py-2.5 shadow-2xl flex items-center gap-2">
          <a
            href={supportWaConsultUrl}
            target="_blank"
            rel="noreferrer"
            className="px-3.5 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-extrabold text-xs flex items-center gap-1.5 shrink-0"
          >
            <MessageCircle size={15} className="text-emerald-600" />
            <span>Tanya WA</span>
          </a>
          <button
            type="button"
            onClick={() => handleOpenRegisterWithVertical(currentVertical.wizardType)}
            className={`flex-1 py-3 px-4 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 shadow-md active:scale-95 ${
              isBengkelLanding
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-slate-950'
                : 'bg-indigo-600 text-white'
            }`}
          >
            <span>Coba Gratis 14 Hari</span>
            <ArrowRight size={14} />
          </button>
        </div>
      )}

      {/* ─── MODAL SIMULASI QRIS (CAFE MODE) ───────────────────────────────── */}
      {qrisModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full border border-slate-100 shadow-2xl text-center">
            <h3 className="text-base font-bold text-slate-900 mb-1">Simulasi Pembayaran QRIS</h3>
            <p className="text-xs text-slate-500 mb-4">
              Total Tagihan: <strong className="text-indigo-600">Rp {cartTotal.toLocaleString('id-ID')}</strong>
            </p>
            <div className="w-48 h-48 mx-auto bg-slate-50 rounded-2xl border border-slate-200 p-3 flex items-center justify-center mb-4">
              <QrCode size={140} className="text-slate-800" />
            </div>
            <button
              type="button"
              onClick={() => {
                setQrisModalOpen(false);
                toast('Simulasi pembayaran QRIS selesai!', 'success');
                setSimulatedCart([]);
              }}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold cursor-pointer"
            >
              Tutup &amp; Selesaikan Transaksi
            </button>
          </div>
        </div>
      )}

      {/* ─── 5-VERTICAL 1-CLICK DEMO ACCOUNTS MODAL ───────────────────────── */}
      {isDemoModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-md p-4 overflow-y-auto">
          <div className="relative w-full max-w-4xl bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden my-6">
            <div className="bg-gradient-to-r from-[#090D16] via-slate-900 to-[#090D16] text-white px-6 sm:px-8 py-6 relative border-b border-slate-800 text-left">
              <button
                type="button"
                onClick={() => setIsDemoModalOpen(false)}
                className="absolute top-5 right-5 text-slate-400 hover:text-white p-2 rounded-full hover:bg-white/10 cursor-pointer"
                title="Tutup Modal"
              >
                <X size={20} />
              </button>
              <div className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-amber-400 mb-1">
                <Sparkles size={14} /> Akses Langsung Tanpa Registrasi
              </div>
              <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white">
                Pilih Akun Demo Industri (1-Klik Masuk)
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 mt-1 max-w-2xl">
                Uji langsung aplikasi asli yang sudah terisi data contoh lengkap sesuai vertikal bisnis Anda.
              </p>
            </div>

            <div className="p-6 sm:p-8 max-h-[75vh] overflow-y-auto bg-slate-50/70">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-left">
                {DEMO_ACCOUNTS.map(acc => {
                  const isLoadingThis = demoLoading && demoTarget === acc.username;
                  const isCurrentActive = acc.id === activeVertical;
                  return (
                    <div
                      key={acc.id}
                      className={`bg-white rounded-2xl p-5 border transition-all flex flex-col justify-between hover:shadow-lg ${
                        isCurrentActive ? 'border-orange-400 shadow-md ring-2 ring-orange-500/20' : 'border-slate-200'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <span className="text-2xl p-2 rounded-xl bg-slate-100">{acc.icon}</span>
                          <span className={`text-[10px] font-extrabold px-2.5 py-1 rounded-full border ${acc.badgeBg}`}>
                            {acc.badge}
                          </span>
                        </div>
                        <h3 className="font-extrabold text-sm text-slate-900">{acc.name}</h3>
                        <div className="text-[11px] font-bold text-slate-500 mt-0.5 mb-2">{acc.verticalLabel}</div>
                        <p className="text-xs text-slate-600 mb-3 leading-relaxed">{acc.desc}</p>
                        <div className="space-y-1.5 mb-4 pt-3 border-t border-slate-100">
                          {acc.features.map((f, i) => (
                            <div key={i} className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                              <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                              <span className="truncate">{f}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="pt-3 border-t border-slate-100">
                        <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 mb-2.5">
                          <span>
                            User: <strong className="text-slate-700">{acc.username}</strong>
                          </span>
                          <span>
                            Pass: <strong className="text-slate-700">{acc.password}</strong>
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={demoLoading}
                          onClick={() => executeDemoLogin(acc.username, acc.password, acc.name, acc.fallbackUser)}
                          className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold text-white shadow-sm flex items-center justify-center gap-1.5 active:scale-95 disabled:opacity-70 cursor-pointer bg-gradient-to-r ${acc.btnGradient}`}
                        >
                          {isLoadingThis ? (
                            <>
                              <RefreshCw size={13} className="animate-spin" />
                              <span>Menyiapkan...</span>
                            </>
                          ) : (
                            <>
                              <Zap size={14} className="fill-white" />
                              <span>Buka Demo {acc.badge} &rarr;</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── REGISTER TRIAL WIZARD MODAL ───────────────────────────────────── */}
      <TenantRegisterWizard
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        initialPlan={selectedPlanCode}
        initialBusinessType={selectedVerticalForRegister}
        onSuccess={() => {
          setIsRegisterOpen(false);
        }}
      />
    </div>
  );
};

export default LandingPageView;
