import { useState, useEffect, useContext, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  TrendingUp, 
  DollarSign, 
  Activity, 
  PieChart as PieChartIcon, 
  Clock, 
  AlertTriangle, 
  Users, 
  RefreshCw, 
  Lightbulb,
  Wallet,
  QrCode,
  Award,
  Utensils,
  CheckCircle2,
  UserCheck,
  Timer,
  ShoppingCart,
  Truck,
  Package,
  FileText,
  Grid,
  ChefHat,
  Sparkles,
  Building2,
  Sliders,
  ShieldCheck,
  Database,
  ArrowUpRight,
  Layers,
  Wifi,
  WifiOff,
  HardDrive,
  Download,
  Store,
  Shirt,
  Coffee,
  Wrench,
  Calendar
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { POSContext } from '../context/POSContext';
import { useVertical } from '../context/VerticalContext';
import OpenShiftModal from './OpenShiftModal';
import OfflineSyncPanel from './OfflineSyncPanel';
import CafeSetupWizardModal from './CafeSetupWizardModal';
import { seedLocalCatalogCache } from '../utils/catalogCacheSeeder';
import { toast } from '../utils/alert';
import useSocket from '../hooks/useSocket';

const BengkelDashboardStats = lazy(() => import('../verticals/bengkel/BengkelDashboardStats').then(m => ({ default: m.BengkelDashboardStats })));
const RentalDashboardStats = lazy(() => import('../verticals/rental/RentalDashboardStats').then(m => ({ default: m.RentalDashboardStats })));


const COLORS = ['#10b981', '#6366f1', '#f59e0b', '#ec4899', '#3b82f6'];

interface LowStockProduct {
  id: number;
  name: string;
  stock: number;
  imageUrl?: string;
}

const DashboardView = () => {
  const navigate = useNavigate();
  const { isRental, isBengkel, isRetail, isCafe, isLaundry } = useVertical();
  const [summary, setSummary] = useState<any>({
    revenue: 0,
    profit: 0,
    transactions: 0,
    averageServiceTime: 0,
    paymentMethods: { Tunai: 0, QRIS: 0, Kartu: 0, Split: 0 },
    cashBreakdown: { cash: 0, digital: 0 },
    hourlySales: [],
    tableOccupancy: { occupied: 0, total: 0, percentage: 0 },
    lowStockProducts: [],
    recentTransactions: [],
    recentStockLogs: [],
    activeShift: null,
    crewOnDuty: [],
    kitchenQueue: 0,
    omzetBonusTier: {
      configured: false,
      enabled: false,
      currentBonus: 0,
      currentTierLabel: 'Target Belum Diatur',
      nextGoalAmount: null as number | null,
      remainingToNext: 0,
      nextTierBonus: 0,
      progressPercent: 0
    }
  });

  const [salesChart, setSalesChart] = useState<any[]>([]);
  const [bestSellers, setBestSellers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [chartMode, setChartMode] = useState<'hourly' | 'weekly' | 'monthly'>('hourly');
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [shiftModalMode, setShiftModalMode] = useState<'open' | 'close'>('open');
  const [isOfflinePanelOpen, setIsOfflinePanelOpen] = useState(false);
  const [isPreCaching, setIsPreCaching] = useState(false);
  const [onboardingStatus, setOnboardingStatus] = useState<any>(null);
  const [hideOnboardingCard, setHideOnboardingCard] = useState(false);
  const [isSetupWizardOpen, setIsSetupWizardOpen] = useState(false);

  const posContext = useContext(POSContext);
  const socket = useSocket();

  const handleQuickPreCache = async () => {
    if (!posContext?.token) return;
    setIsPreCaching(true);
    try {
      await seedLocalCatalogCache(posContext.token);
      toast('Katalog & master data berhasil diunduh ke cache memori lokal browser!', 'success');
    } catch (err: any) {
      toast('Gagal pre-cache katalog: ' + (err.message || 'Koneksi bermasalah'), 'error');
    } finally {
      setIsPreCaching(false);
    }
  };

  const formatCurrency = (val: number) => `Rp ${(val || 0).toLocaleString('id-ID')}`;

  const fetchSalesChart = async (days: number) => {
    try {
      const headers = { Authorization: `Bearer ${posContext?.token}` };
      const tzOffset = new Date().getTimezoneOffset();
      const res = await fetch(`/api/analytics/sales-chart?days=${days}&tzOffset=${tzOffset}`, { headers });
      if (res.ok) setSalesChart(await res.json());
    } catch (e) {
      console.error('Failed to load sales chart', e);
    }
  };

  const fetchAnalytics = async () => {
    setLoading(true);
    try {
      const headers = { Authorization: `Bearer ${posContext?.token}` };
      const tzOffset = new Date().getTimezoneOffset();
      
      const [summaryRes, bestSellersRes, onboardingRes] = await Promise.all([
        fetch(`/api/analytics/summary?tzOffset=${tzOffset}`, { headers }),
        fetch('/api/analytics/best-sellers', { headers }),
        isCafe ? fetch('/api/settings/onboarding-status', { headers }) : Promise.resolve(null)
      ]);

      if (summaryRes.ok) {
        const sumData = await summaryRes.json();
        setSummary(sumData);
      }
      if (bestSellersRes.ok) setBestSellers(await bestSellersRes.json());
      if (onboardingRes && onboardingRes.ok) {
        setOnboardingStatus(await onboardingRes.json());
      }
      
      // Also fetch chart based on current mode
      if (chartMode === 'weekly') fetchSalesChart(7);
      if (chartMode === 'monthly') fetchSalesChart(30);

    } catch (error) {
      console.error('Failed to load analytics', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (posContext?.token) {
      fetchAnalytics();
    }

    const handleRealtimeUpdate = () => {
      fetchAnalytics();
    };

    socket.on('order:new', handleRealtimeUpdate);
    socket.on('order:paid', handleRealtimeUpdate);
    socket.on('order:void', handleRealtimeUpdate);
    socket.on('shift:status_change', handleRealtimeUpdate);
    socket.on('shift:opened', handleRealtimeUpdate);
    socket.on('shift:closed', handleRealtimeUpdate);

    return () => {
      socket.off('order:new', handleRealtimeUpdate);
      socket.off('order:paid', handleRealtimeUpdate);
      socket.off('order:void', handleRealtimeUpdate);
      socket.off('shift:status_change', handleRealtimeUpdate);
      socket.off('shift:opened', handleRealtimeUpdate);
      socket.off('shift:closed', handleRealtimeUpdate);
    };
  }, [socket, posContext?.token]);

  useEffect(() => {
    if (posContext?.token && !loading) {
      if (chartMode === 'weekly') fetchSalesChart(7);
      if (chartMode === 'monthly') fetchSalesChart(30);
    }
  }, [chartMode]);

  // ─── BENGKEL VERTICAL: Tampilkan dashboard bengkel khusus ────────────────
  if (isBengkel) {
    return (
      <div className="p-3 sm:p-6 pb-28 sm:pb-16 w-full max-w-[1600px] mx-auto">
        <Suspense fallback={
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <div className="w-10 h-10 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" />
            <p className="text-xs font-semibold text-slate-500">Memuat dashboard bengkel...</p>
          </div>
        }>
          <BengkelDashboardStats />
        </Suspense>
      </div>
    );
  }

  // ─── RENTAL VERTICAL: Tampilkan dashboard rental khusus ──────────────────
  if (isRental) {
    return (
      <div className="p-3 sm:p-6 pb-28 sm:pb-16 w-full max-w-[1600px] mx-auto">
        <Suspense fallback={
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <div className="w-10 h-10 border-4 border-amber-200 border-t-amber-600 rounded-full animate-spin" />
            <p className="text-xs font-semibold text-slate-500">Memuat dashboard rental...</p>
          </div>
        }>
          <RentalDashboardStats 
            activeShift={summary.activeShift}
            onOpenShift={() => {
              setShiftModalMode('open');
              setIsShiftModalOpen(true);
            }}
            onCloseShift={() => {
              setShiftModalMode('close');
              setIsShiftModalOpen(true);
            }}
          />
        </Suspense>

        {/* Modal Buka/Tutup Shift Kasir Rental */}
        <OpenShiftModal
          isOpen={isShiftModalOpen}
          mode={shiftModalMode}
          onClose={() => setIsShiftModalOpen(false)}
          onSuccess={() => {
            setIsShiftModalOpen(false);
            posContext?.fetchActiveShift();
            fetchAnalytics();
          }}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-slate-50 h-full min-h-[400px] gap-3">
        <div className="w-10 h-10 border-4 border-slate-200 border-t-indigo-600 rounded-full animate-spin" />
        <p className="text-slate-500 font-bold text-xs">Memuat wawasan analitik eksekutif...</p>
      </div>
    );
  }

  // Calculate Average Ticket Size
  const avgTicket = summary.transactions > 0 ? Math.round(summary.revenue / summary.transactions) : 0;

  // Prepare payment method data for list
  const paymentChartData = Object.entries(summary.paymentMethods || {})
    .map(([name, value]) => ({ name, value: Number(value) }))
    .filter(item => item.value > 0);

  // Get service speed classification
  const getServiceStatus = (mins: number) => {
    if (mins === 0) return { label: 'Belum ada data', color: '#64748b', bg: '#f1f5f9' };
    if (mins <= 10) return { label: 'Sangat Cepat', color: '#166534', bg: '#dcfce7' };
    if (mins <= 18) return { label: 'Normal Standar', color: '#854d0e', bg: '#fef9c3' };
    return { label: 'Perlu Perhatian', color: '#991b1b', bg: '#fee2e2' };
  };
  const serviceSpeed = getServiceStatus(summary.averageServiceTime);

  const activeShift = summary.activeShift;
  const bonusTier = summary.omzetBonusTier;
  const cashAmount = summary.cashBreakdown?.cash ?? (summary.paymentMethods?.Tunai || 0);
  const digitalAmount = summary.cashBreakdown?.digital ?? ((summary.revenue || 0) - cashAmount);

  // ─── VERTICAL IDENTITY HELPERS ──────────────────────────────────────────
  const dashboardTitle = isRetail 
    ? 'Dashboard Toko & Grosir' 
    : isLaundry 
      ? 'Dashboard Laundry & Kiloan' 
      : isRental 
        ? 'Dashboard Sanggar & Rental' 
        : isBengkel 
          ? 'Dashboard Bengkel & Servis' 
          : 'Dashboard Eksekutif Kafe';

  const dashboardSubtitle = (() => {
    const store = posContext?.settings?.storeName || 'Toko';
    if (isRetail) return `Pusat kendali penjualan kasir, stok gudang, armada kirim & piutang ${store}`;
    if (isLaundry) return `Pusat kendali antrean cuci, rak simpan pelanggan, timbangan & kasir ${store}`;
    if (isRental) return `Pusat kendali kontrak sewa, fitting busana, perhiasan adat & kasir ${store}`;
    if (isBengkel) return `Pusat kendali antrean SPK servis, sparepart gudang, mekanik & kasir ${store}`;
    return `Pusat kendali operasional, finansial, dapur & kru ${store}`;
  })();

  const transactionUnit = isRetail ? 'Faktur' : isLaundry ? 'Nota Cuci' : isRental ? 'Sewa' : isBengkel ? 'SPK' : 'Struk';
  const staffRoleFallback = isRetail ? 'Kru Toko' : isLaundry ? 'Kru Laundry' : isBengkel ? 'Mekanik / Staf' : isRental ? 'Kru Sanggar' : 'Kru Resto';

  return (
    <div className="p-3 sm:p-6 pb-28 sm:pb-16 w-full flex flex-col gap-5 sm:gap-6 max-w-[1600px] mx-auto">
      
      {/* ─── 1. TOP HEADER & SHIFT LIVE STATUS ────────────────────────────── */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-xl text-white flex items-center justify-center shadow-md shrink-0 ${
            isRetail 
              ? 'bg-gradient-to-tr from-emerald-600 to-teal-500 shadow-emerald-100'
              : isLaundry
                ? 'bg-gradient-to-tr from-cyan-600 to-blue-500 shadow-cyan-100'
                : isRental
                  ? 'bg-gradient-to-tr from-amber-600 to-orange-500 shadow-amber-100'
                  : isBengkel
                    ? 'bg-gradient-to-tr from-violet-600 to-indigo-600 shadow-violet-100'
                    : 'bg-gradient-to-tr from-indigo-600 to-indigo-500 shadow-indigo-100'
          }`}>
            {isRetail ? <Store size={22} /> : isLaundry ? <Sparkles size={22} /> : isRental ? <Layers size={22} /> : isBengkel ? <Wrench size={22} /> : <Activity size={22} />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                {dashboardTitle}
              </h2>
              <span className={`hidden sm:inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                isRetail 
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                  : isLaundry
                    ? 'bg-cyan-50 text-cyan-700 border border-cyan-100'
                    : isRental
                      ? 'bg-amber-50 text-amber-700 border border-amber-100'
                      : 'bg-indigo-50 text-indigo-700 border border-indigo-100'
              }`}>
                {isRetail ? 'Retail & Grosir' : isLaundry ? 'Laundry POS' : isRental ? 'Rental POS' : 'F&B POS'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {dashboardSubtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
          {/* Active Shift Indicator Pill */}
          {activeShift ? (
            <button
              type="button"
              onClick={() => {
                setShiftModalMode('close');
                setIsShiftModalOpen(true);
              }}
              className="bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 hover:border-emerald-300 text-emerald-800 px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-2 shadow-xs transition-all active:scale-95 cursor-pointer"
              title="Shift Kasir Aktif - Klik untuk Rekonsiliasi & Tutup Shift"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Shift: <strong className="text-emerald-950">{activeShift.user?.name || activeShift.user?.username || 'Kasir'}</strong></span>
              <span className="text-[10px] text-emerald-700 bg-emerald-200/60 px-1.5 py-0.5 rounded-md font-semibold">Tutup Shift</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setShiftModalMode('open');
                setIsShiftModalOpen(true);
              }}
              className="bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 hover:border-amber-300 px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer"
            >
              <Timer size={13} className="text-amber-600 animate-bounce" />
              <span>+ Buka Shift Kasir</span>
            </button>
          )}

          {/* Toggle Kecil Notifikasi Offline di Atas (Sesuai Permintaan User - Tanpa Teks Panjang) */}
          <button
            type="button"
            onClick={() => setIsOfflinePanelOpen(true)}
            className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold border shadow-xs transition-all active:scale-95 cursor-pointer ${
              posContext?.isOnline
                ? (posContext?.offlineQueueCount && posContext.offlineQueueCount > 0)
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-200 animate-pulse'
            }`}
            title={posContext?.isOnline ? 'Cloud SaaS Online (Klik untuk Pengaturan Offline & Cache)' : 'Mode Offline Lokal Aktif (Klik untuk Sinkronisasi)'}
          >
            <span className="relative flex h-2 w-2">
              <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                posContext?.isOnline ? 'bg-emerald-400' : 'bg-rose-400'
              }`} />
              <span className={`relative inline-flex rounded-full h-2 w-2 ${
                posContext?.isOnline ? 'bg-emerald-500' : 'bg-rose-500'
              }`} />
            </span>
            {posContext?.isOnline ? <Wifi size={13} className="text-emerald-600" /> : <WifiOff size={13} className="text-rose-600" />}
            <span className="font-extrabold text-[11px] hidden sm:inline">
              {posContext?.isOnline ? 'Cloud' : 'Offline'}
            </span>
            {Boolean(posContext?.offlineQueueCount && posContext.offlineQueueCount > 0) && (
              <span className="text-[10px] px-1.5 py-0.2 rounded-full font-black bg-amber-400 text-slate-950 animate-bounce">
                {posContext?.offlineQueueCount}
              </span>
            )}
          </button>

          <button
            onClick={fetchAnalytics}
            className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-white text-slate-700 hover:text-indigo-600 border border-slate-200 hover:border-indigo-300 rounded-xl font-bold text-xs shadow-xs transition-all active:scale-95 cursor-pointer"
            title="Muat ulang data terbaru"
          >
            <RefreshCw size={13} /> <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* ─── 1B. CAFE SELF-SERVE ONBOARDING CHECKLIST BANNER ───────────────── */}
      {isCafe && onboardingStatus && onboardingStatus.progressPercent < 100 && !hideOnboardingCard && (
        <div className="bg-gradient-to-r from-indigo-950 via-slate-900 to-indigo-950 text-white rounded-2xl p-4 sm:p-5 border border-indigo-800/60 shadow-md">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3.5">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-400 text-slate-950">
                  Panduan Setup Mandiri
                </span>
                <span className="text-xs font-bold text-indigo-200">
                  {onboardingStatus.completedSteps} dari {onboardingStatus.totalSteps} langkah selesai ({onboardingStatus.progressPercent}%)
                </span>
              </div>
              <h3 className="text-sm sm:text-base font-black text-white mt-1">
                Lengkapi Persiapan Operasional Kafe Anda
              </h3>
              <p className="text-xs text-slate-300">
                Ikuti langkah di bawah agar Kasir POS, QR Self-Order Meja, KDS Bar/Dapur, dan Pemotongan Bahan Baku berjalan otomatis.
              </p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-center">
              <div className="w-28 bg-slate-800 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-emerald-400 h-full rounded-full transition-all duration-500"
                  style={{ width: `${onboardingStatus.progressPercent}%` }}
                />
              </div>
              <button
                type="button"
                onClick={() => setIsSetupWizardOpen(true)}
                className="text-[11px] font-black text-slate-950 bg-amber-400 hover:bg-amber-300 px-2.5 py-1 rounded-lg shadow-xs transition-colors cursor-pointer shrink-0"
              >
                Setup Wizard Cepat
              </button>
              <button
                type="button"
                onClick={() => setHideOnboardingCard(true)}
                className="text-[11px] font-bold text-slate-300 hover:text-white px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Sembunyikan
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {(onboardingStatus.checklist || []).map((step: any) => (
              <div
                key={step.id}
                onClick={() => navigate(step.actionUrl === '/products' ? '/produk' : step.actionUrl === '/tables' ? '/meja' : step.actionUrl === '/ingredients' ? '/bahan-baku' : step.actionUrl === '/users' ? '/karyawan' : '/pengaturan')}
                title={step.tooltip}
                className={`p-3 rounded-xl border transition-all cursor-pointer flex items-start gap-2.5 ${
                  step.completed
                    ? 'bg-emerald-950/40 border-emerald-700/50 text-emerald-100'
                    : 'bg-white/5 hover:bg-white/10 border-white/10 text-white'
                }`}
              >
                <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-black shrink-0 mt-0.5 ${
                  step.completed ? 'bg-emerald-500 text-slate-950' : 'bg-indigo-500/40 text-indigo-200 border border-indigo-400/40'
                }`}>
                  {step.completed ? '✓' : '•'}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-extrabold truncate">{step.title}</div>
                  <p className="text-[11px] text-slate-300 line-clamp-2 mt-0.5 leading-snug">{step.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── 2. QUICK ACTION SHORTCUT HUB (MOBILE ONLY TOOLBAR) ─────────────── */}
      <div className="md:hidden bg-white p-3 rounded-2xl border border-slate-200/80 shadow-xs">
        <div className="flex items-center justify-between mb-2.5 px-1">
          <span className="text-[10.5px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Sparkles size={13} className="text-indigo-600" /> Menu Pintasan Cepat
          </span>
          <span className="text-[10px] font-bold text-slate-400">1-Tap Akses</span>
        </div>

        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 sm:gap-2.5">
          {/* 1. Kasir POS */}
          <button
            type="button"
            onClick={() => { 
              posContext?.triggerHaptic(20); 
              navigate(isLaundry ? '/laundry' : isBengkel ? '/bengkel' : isRental ? '/rental' : '/pos'); 
            }}
            className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-indigo-50/60 hover:bg-indigo-100/60 border border-indigo-100/80 transition-all active:scale-95 cursor-pointer text-center group"
          >
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
              <ShoppingCart size={17} />
            </div>
            <span className="text-[10.5px] font-extrabold text-indigo-950 tracking-tight leading-tight line-clamp-1">
              {isRetail ? 'Kasir Grosir' : isLaundry ? 'Kasir Laundry' : isBengkel ? 'Kasir Bengkel' : isRental ? 'Kasir Rental' : 'Kasir POS'}
            </span>
            <span className="text-[8.5px] font-semibold text-indigo-600/80 leading-none">Transaksi</span>
          </button>

          {/* 2. Shift Kasir */}
          <button
            type="button"
            onClick={() => {
              posContext?.triggerHaptic(15);
              setShiftModalMode(activeShift ? 'close' : 'open');
              setIsShiftModalOpen(true);
            }}
            className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-amber-50/60 hover:bg-amber-100/60 border border-amber-100/80 transition-all active:scale-95 cursor-pointer text-center group"
          >
            <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
              <Timer size={17} />
            </div>
            <span className="text-[10.5px] font-extrabold text-amber-950 tracking-tight leading-tight line-clamp-1">
              Shift Kasir
            </span>
            <span className="text-[8.5px] font-semibold text-amber-700/80 leading-none">
              {activeShift ? 'Aktif' : 'Buka Shift'}
            </span>
          </button>

          {/* 3. Vertikal Spesifik: Surat Jalan (Retail), Papan Cucian (Laundry), SPK (Bengkel), Sewa (Rental), Meja (Cafe) */}
          {isRetail ? (
            <button
              type="button"
              onClick={() => { posContext?.triggerHaptic(15); navigate('/retail/surat-jalan'); }}
              className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-purple-50/60 hover:bg-purple-100/60 border border-purple-100/80 transition-all active:scale-95 cursor-pointer text-center group"
            >
              <div className="w-9 h-9 rounded-xl bg-purple-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
                <Truck size={17} />
              </div>
              <span className="text-[10.5px] font-extrabold text-purple-950 tracking-tight leading-tight line-clamp-1">
                Surat Jalan
              </span>
              <span className="text-[8.5px] font-semibold text-purple-600/80 leading-none">Armada Toko</span>
            </button>
          ) : isLaundry ? (
            <button
              type="button"
              onClick={() => { posContext?.triggerHaptic(15); navigate('/laundry-kanban'); }}
              className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-cyan-50/60 hover:bg-cyan-100/60 border border-cyan-100/80 transition-all active:scale-95 cursor-pointer text-center group"
            >
              <div className="w-9 h-9 rounded-xl bg-cyan-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
                <Layers size={17} />
              </div>
              <span className="text-[10.5px] font-extrabold text-cyan-950 tracking-tight leading-tight line-clamp-1">
                Papan Cucian
              </span>
              <span className="text-[8.5px] font-semibold text-cyan-600/80 leading-none">Status Kanban</span>
            </button>
          ) : isRental ? (
            <button
              type="button"
              onClick={() => { posContext?.triggerHaptic(15); navigate('/rental-kanban'); }}
              className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-amber-50/60 hover:bg-amber-100/60 border border-amber-100/80 transition-all active:scale-95 cursor-pointer text-center group"
            >
              <div className="w-9 h-9 rounded-xl bg-amber-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
                <Calendar size={17} />
              </div>
              <span className="text-[10.5px] font-extrabold text-amber-950 tracking-tight leading-tight line-clamp-1">
                Papan Sewa
              </span>
              <span className="text-[8.5px] font-semibold text-amber-600/80 leading-none">Fitting &amp; Sewa</span>
            </button>
          ) : isBengkel ? (
            <button
              type="button"
              onClick={() => { posContext?.triggerHaptic(15); navigate('/bengkel'); }}
              className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-violet-50/60 hover:bg-violet-100/60 border border-violet-100/80 transition-all active:scale-95 cursor-pointer text-center group"
            >
              <div className="w-9 h-9 rounded-xl bg-violet-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
                <Wrench size={17} />
              </div>
              <span className="text-[10.5px] font-extrabold text-violet-950 tracking-tight leading-tight line-clamp-1">
                Papan SPK
              </span>
              <span className="text-[8.5px] font-semibold text-violet-600/80 leading-none">Antrean Servis</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => { posContext?.triggerHaptic(15); navigate('/meja'); }}
              className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-emerald-50/60 hover:bg-emerald-100/60 border border-emerald-100/80 transition-all active:scale-95 cursor-pointer text-center group"
            >
              <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
                <Grid size={17} />
              </div>
              <span className="text-[10.5px] font-extrabold text-emerald-950 tracking-tight leading-tight line-clamp-1">
                Denah Meja
              </span>
              <span className="text-[8.5px] font-semibold text-emerald-600/80 leading-none">Dine-In</span>
            </button>
          )}

          {/* 4. Katalog Produk & Stok */}
          <button
            type="button"
            onClick={() => { posContext?.triggerHaptic(15); navigate('/produk'); }}
            className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-blue-50/60 hover:bg-blue-100/60 border border-blue-100/80 transition-all active:scale-95 cursor-pointer text-center group"
          >
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
              {isLaundry ? <Sparkles size={17} /> : isRental ? <Shirt size={17} /> : isCafe ? <Coffee size={17} /> : <Package size={17} />}
            </div>
            <span className="text-[10.5px] font-extrabold text-blue-950 tracking-tight leading-tight line-clamp-1">
              {isRetail ? 'Katalog Stok' : isLaundry ? 'Layanan Cuci' : isRental ? 'Koleksi Busana' : isBengkel ? 'Katalog Part' : 'Daftar Menu'}
            </span>
            <span className="text-[8.5px] font-semibold text-blue-600/80 leading-none">
              {isRetail ? 'Data Barang' : isLaundry ? 'Tarif & Paket' : isRental ? 'Data Baju' : isBengkel ? 'Sparepart' : 'Menu & Resep'}
            </span>
          </button>

          {/* 5. Arus Kas / Petty Cash */}
          <button
            type="button"
            onClick={() => { posContext?.triggerHaptic(15); navigate('/kas'); }}
            className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-rose-50/60 hover:bg-rose-100/60 border border-rose-100/80 transition-all active:scale-95 cursor-pointer text-center group"
          >
            <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
              <Wallet size={17} />
            </div>
            <span className="text-[10.5px] font-extrabold text-rose-950 tracking-tight leading-tight line-clamp-1">
              Arus Kas
            </span>
            <span className="text-[8.5px] font-semibold text-rose-600/80 leading-none">Buku Kas</span>
          </button>

          {/* 6. Laporan Keuangan */}
          <button
            type="button"
            onClick={() => { posContext?.triggerHaptic(15); navigate('/laporan'); }}
            className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200/80 transition-all active:scale-95 cursor-pointer text-center group"
          >
            <div className="w-9 h-9 rounded-xl bg-slate-800 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform mb-1">
              <FileText size={17} />
            </div>
            <span className="text-[10.5px] font-extrabold text-slate-900 tracking-tight leading-tight line-clamp-1">
              Laporan
            </span>
            <span className="text-[8.5px] font-semibold text-slate-500 leading-none">Rekap Harian</span>
          </button>
        </div>
      </div>

      {/* ─── 3. FOUR SYSTEMATIC & SYMMETRIC KPI CARDS (2-COL MOBILE GRID) ─── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        
        {/* 1. Pendapatan Kotor (Revenue) */}
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs hover:shadow-md transition-all flex flex-col justify-between relative overflow-hidden group min-h-[105px] sm:min-h-[130px]">
          <div className="flex justify-between items-start mb-1.5">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-black border border-indigo-100 shrink-0">
              <DollarSign size={16} className="sm:w-5 sm:h-5" />
            </div>
            <span className="text-[9px] sm:text-[10px] font-bold text-indigo-700 bg-indigo-50/90 px-1.5 sm:px-2 py-0.5 rounded-full border border-indigo-100 truncate max-w-[90px]">
              {summary.transactions} {transactionUnit}
            </span>
          </div>
          <div>
            <div className="text-[9.5px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider truncate">
              Pendapatan Kotor
            </div>
            <div className="text-sm sm:text-xl lg:text-2xl font-black text-slate-900 tracking-tight leading-tight my-0.5 truncate">
              {formatCurrency(summary.revenue)}
            </div>
            <div className="text-[9.5px] sm:text-xs font-semibold text-slate-400 truncate">
              Rerata: <strong className="text-slate-700 font-bold">{formatCurrency(avgTicket)}</strong>
            </div>
          </div>
        </div>

        {/* 2. Estimasi Laba Bersih */}
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs hover:shadow-md transition-all flex flex-col justify-between relative overflow-hidden group min-h-[105px] sm:min-h-[130px]">
          <div className="flex justify-between items-start mb-1.5">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center font-black border border-emerald-100 shrink-0">
              <TrendingUp size={16} className="sm:w-5 sm:h-5" />
            </div>
            <span className="text-[9px] sm:text-[10px] font-bold text-emerald-700 bg-emerald-50/90 px-1.5 sm:px-2 py-0.5 rounded-full border border-emerald-100 truncate max-w-[90px]">
              Margin {summary.revenue > 0 ? Math.round((summary.profit / summary.revenue) * 100) : 0}%
            </span>
          </div>
          <div>
            <div className="text-[9.5px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider truncate">
              Estimasi Laba Bersih
            </div>
            <div className="text-sm sm:text-xl lg:text-2xl font-black text-emerald-600 tracking-tight leading-tight my-0.5 truncate">
              {formatCurrency(summary.profit)}
            </div>
            <div className="text-[9.5px] sm:text-xs font-semibold text-slate-400 truncate">
              HPP: <strong className="text-slate-700 font-bold">{formatCurrency(Math.max(0, (summary.revenue || 0) - (summary.profit || 0)))}</strong>
            </div>
          </div>
        </div>

        {/* 3. Kas Fisik di Laci POS (Cash) */}
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs hover:shadow-md transition-all flex flex-col justify-between relative overflow-hidden group min-h-[105px] sm:min-h-[130px]">
          <div className="flex justify-between items-start mb-1.5">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center font-black border border-amber-100 shrink-0">
              <Wallet size={16} className="sm:w-5 sm:h-5" />
            </div>
            <span className="text-[9px] sm:text-[10px] font-bold text-amber-800 bg-amber-50/90 px-1.5 sm:px-2 py-0.5 rounded-full border border-amber-200 truncate max-w-[90px]">
              Fisik Laci
            </span>
          </div>
          <div>
            <div className="text-[9.5px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider truncate">
              Uang Kas Fisik
            </div>
            <div className="text-sm sm:text-xl lg:text-2xl font-black text-amber-700 tracking-tight leading-tight my-0.5 truncate">
              {formatCurrency(cashAmount)}
            </div>
            <div className="text-[9.5px] sm:text-xs font-semibold text-slate-400 truncate">
              Porsi: <strong className="text-slate-700 font-bold">{summary.revenue > 0 ? Math.round((cashAmount / summary.revenue) * 100) : 0}%</strong>
            </div>
          </div>
        </div>

        {/* 4. Non-Tunai / QRIS / Digital */}
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs hover:shadow-md transition-all flex flex-col justify-between relative overflow-hidden group min-h-[105px] sm:min-h-[130px]">
          <div className="flex justify-between items-start mb-1.5">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-black border border-blue-100 shrink-0">
              <QrCode size={16} className="sm:w-5 sm:h-5" />
            </div>
            <span className="text-[9px] sm:text-[10px] font-bold text-blue-800 bg-blue-50/90 px-1.5 sm:px-2 py-0.5 rounded-full border border-blue-200 truncate max-w-[90px]">
              Non-Tunai
            </span>
          </div>
          <div>
            <div className="text-[9.5px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider truncate">
              Digital / Transfer
            </div>
            <div className="text-sm sm:text-xl lg:text-2xl font-black text-blue-700 tracking-tight leading-tight my-0.5 truncate">
              {formatCurrency(digitalAmount)}
            </div>
            <div className="text-[9.5px] sm:text-xs font-semibold text-slate-400 truncate">
              Porsi: <strong className="text-slate-700 font-bold">{summary.revenue > 0 ? Math.round((digitalAmount / summary.revenue) * 100) : 0}%</strong>
            </div>
          </div>
        </div>

      </div>

      {/* ─── 3. ROW 2: TREN PENJUALAN & TIER TARGET HARIAN ────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        
        {/* Sales Chart Card (2 Columns) */}
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 flex flex-col justify-between shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <TrendingUp size={18} className="text-indigo-600" /> Tren Penjualan Real-time
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">Grafik dinamika omzet harian berdasarkan waktu</p>
            </div>
            {/* Toggle Modes */}
            <div className="bg-slate-100 p-1 rounded-xl flex gap-1 self-start sm:self-auto border border-slate-200/60">
              <button
                onClick={() => setChartMode('hourly')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${chartMode === 'hourly' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
              >
                Hari Ini
              </button>
              <button
                onClick={() => setChartMode('weekly')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${chartMode === 'weekly' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
              >
                7 Hari
              </button>
              <button
                onClick={() => setChartMode('monthly')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${chartMode === 'monthly' ? 'bg-white text-indigo-600 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
              >
                30 Hari
              </button>
            </div>
          </div>

          <div className="h-64 sm:h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartMode === 'hourly' ? (summary.hourlySales?.filter((d: any) => d.sales > 0) || []) : salesChart} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorSales" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35}/>
                    <stop offset="95%" stopColor="#6366f1" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey={chartMode === 'hourly' ? "hour" : "name"} axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 700 }} dy={10} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11, fontWeight: 700 }} tickFormatter={val => `Rp ${val / 1000}k`} dx={0} />
                <Tooltip 
                  cursor={{ stroke: '#6366f1', strokeWidth: 1, strokeDasharray: '4 4' }} 
                  formatter={(val: any) => [formatCurrency(Number(val)), 'Omzet']} 
                  labelStyle={{ fontWeight: 800, color: '#1e293b', paddingBottom: '0.25rem' }} 
                  contentStyle={{ borderRadius: '0.75rem', border: 'none', boxShadow: '0 10px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.1)', padding: '0.75rem 1rem' }} 
                />
                <Area type="monotone" dataKey="sales" stroke="#6366f1" strokeWidth={3} fillOpacity={1} fill="url(#colorSales)" activeDot={{ r: 6, fill: '#6366f1', stroke: 'white', strokeWidth: 2 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Bonus Tier & Payment Methods (1 Column) */}
        <div className="lg:col-span-1 flex flex-col gap-4 justify-between">
          
          {/* Target Tier Bonus Omzet Harian */}
          <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-indigo-900 text-white rounded-2xl p-5 shadow-sm border border-indigo-800/40 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-amber-400/20 text-amber-400 flex items-center justify-center">
                    <Award size={18} />
                  </div>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-amber-300">Tier Bonus Omzet</h4>
                    <div className="text-[10px] text-indigo-300">Target per staf full-time</div>
                  </div>
                </div>
                {bonusTier?.configured && bonusTier?.enabled && (
                  <span className="px-2.5 py-1 rounded-full bg-amber-400 text-slate-950 font-black text-xs shadow-xs">
                    {formatCurrency(bonusTier?.currentBonus || 0)}
                  </span>
                )}
              </div>

              {(!bonusTier?.configured || !bonusTier?.enabled) ? (
                <div className="mt-4 bg-white/10 p-4 rounded-xl border border-dashed border-white/20 text-center space-y-2">
                  <p className="text-xs font-bold text-white">Target Omzet Harian Belum Diatur</p>
                  <p className="text-[11px] text-indigo-200 leading-relaxed">
                    Atur target omzet harian &amp; tier bonus kru sesuai skala bisnis Anda di menu Pengaturan.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('/pengaturan')}
                    className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-[11px] transition-all cursor-pointer"
                  >
                    <span>Atur Target Omzet</span>
                    <ArrowUpRight size={13} />
                  </button>
                </div>
              ) : (
                <div className="mt-4 bg-white/10 p-3.5 rounded-xl border border-white/10 backdrop-blur-xs">
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-indigo-200">Status Capaian:</span>
                    <span className="font-black text-white">{bonusTier?.currentTierLabel || 'Target Aktif'}</span>
                  </div>
                  {bonusTier?.nextGoalAmount && (
                    <div className="mt-2.5">
                      <div className="flex justify-between text-[11px] text-indigo-200 mb-1.5">
                        <span>Menuju Bonus {formatCurrency(bonusTier.nextTierBonus || 0)}</span>
                        <span className="font-bold text-amber-300">Sisa {formatCurrency(bonusTier.remainingToNext)}</span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
                        <div 
                          className="h-full bg-gradient-to-r from-amber-400 to-amber-300 rounded-full transition-all duration-500" 
                          style={{ width: `${bonusTier.progressPercent}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="text-[10px] text-indigo-300/80 mt-3 flex items-center gap-1.5">
              <Lightbulb size={12} className="text-amber-400 shrink-0" />
              <span>Dihitung otomatis dari konfigurasi target omzet tenant.</span>
            </div>
          </div>

          {/* Payment Methods Breakdown */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 flex flex-col gap-3 shadow-xs">
            <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5 uppercase tracking-wider">
              <PieChartIcon size={14} className="text-indigo-600" /> Komposisi Metode Pembayaran
            </h4>
            <div className="flex flex-col gap-2">
              {paymentChartData.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center">Belum ada transaksi hari ini</div>
              ) : (
                paymentChartData.map((item, index) => {
                  const pct = summary.revenue > 0 ? Math.round((item.value / summary.revenue) * 100) : 0;
                  return (
                    <div key={item.name} className="flex justify-between items-center bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs">
                      <div className="flex items-center gap-2">
                        <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                        <span className="font-bold text-slate-700">{item.name}</span>
                        <span className="text-[10px] text-slate-400 font-medium">({pct}%)</span>
                      </div>
                      <span className="font-black text-slate-900">{formatCurrency(item.value)}</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

        </div>

      </div>

      {/* ─── 4. ROW 3: OPERASIONAL (RETAIL: ARMADA & PIUTANG vs CAFE: DAPUR & MEJA) ─── */}
      {isRetail ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          
          {/* Card 1: Status Pengiriman Armada & Surat Jalan (DO) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Truck size={17} className="text-purple-600" /> Pengiriman Armada &amp; Surat Jalan
              </h3>
              {(summary.deliveryOrdersSummary?.inTransit || 0) > 0 ? (
                <span className="px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-800 font-black text-[10px] animate-pulse">
                  {summary.deliveryOrdersSummary?.inTransit} In-Transit
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] border border-slate-200">
                  Armada Standby
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 py-3 bg-purple-50/40 rounded-xl border border-purple-100 my-2 text-center">
              <div className="flex flex-col items-center justify-center p-2">
                <span className="text-xs font-bold text-amber-700">Antre / Muat</span>
                <span className="text-xl font-black text-amber-900 mt-0.5">
                  {summary.deliveryOrdersSummary?.pending || 0}
                </span>
                <span className="text-[9px] text-amber-600/80">Pending DO</span>
              </div>
              <div className="flex flex-col items-center justify-center p-2 border-x border-purple-100">
                <span className="text-xs font-bold text-purple-700">Jalan</span>
                <span className="text-xl font-black text-purple-900 mt-0.5">
                  {summary.deliveryOrdersSummary?.inTransit || 0}
                </span>
                <span className="text-[9px] text-purple-600/80">Di Armada</span>
              </div>
              <div className="flex flex-col items-center justify-center p-2">
                <span className="text-xs font-bold text-emerald-700">Terkirim</span>
                <span className="text-xl font-black text-emerald-900 mt-0.5">
                  {summary.deliveryOrdersSummary?.delivered || 0}
                </span>
                <span className="text-[9px] text-emerald-600/80">Hari Ini</span>
              </div>
            </div>

            <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100 text-[11px]">
              <span className="text-slate-500 font-medium">Logistik pickup &amp; ekspedisi</span>
              <button
                type="button"
                onClick={() => navigate('/retail/surat-jalan')}
                className="text-purple-700 hover:text-purple-900 font-bold flex items-center gap-1 hover:underline cursor-pointer"
              >
                <span>Kelola Surat Jalan</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          </div>

          {/* Card 2: Buku Piutang Pelanggan & Bon Tempo (AR) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Wallet size={17} className="text-rose-600" /> Buku Piutang &amp; Bon Tempo
              </h3>
              {(summary.arSummary?.overdueCount || 0) > 0 ? (
                <span className="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-black text-[10px] animate-pulse">
                  {summary.arSummary?.overdueCount} Lewat Tempo
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px] border border-emerald-100">
                  Lancar
                </span>
              )}
            </div>

            <div className="flex flex-col justify-center items-center py-3 bg-slate-50 rounded-xl border border-slate-100 my-2">
              <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Total Piutang Belum Lunas</div>
              <div className="text-2xl font-black text-slate-900 tracking-tight mt-0.5">
                {formatCurrency(summary.arSummary?.totalActive || 0)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1">
                {summary.arSummary?.activeCount || 0} Nota Bon Pelanggan Aktif
              </div>
            </div>

            <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100 text-[11px]">
              <span className="text-slate-500 font-medium">
                {(summary.arSummary?.overdueCount || 0) > 0 ? (
                  <strong className="text-rose-600 font-bold">Macet: {formatCurrency(summary.arSummary?.totalOverdue || 0)}</strong>
                ) : (
                  <span>Tidak ada tunggakan macet</span>
                )}
              </span>
              <button
                type="button"
                onClick={() => navigate('/laporan')}
                className="text-indigo-600 hover:text-indigo-800 font-bold flex items-center gap-1 hover:underline cursor-pointer"
              >
                <span>Buku Piutang</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          </div>

          {/* Card 3: Top 5 Produk Grosir / Sembako Terlaris */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-2">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Award size={17} className="text-amber-500" /> Top Produk Terlaris
              </h3>
              <span className="text-[10px] text-slate-400 font-semibold">Top 5</span>
            </div>

            <div className="flex flex-col gap-1.5 flex-1 justify-center my-1">
              {bestSellers.slice(0, 5).map((item, index) => {
                const maxQty = bestSellers[0]?.qty || 1;
                const percent = (item.qty / maxQty) * 100;
                
                return (
                  <div key={item.id} className="relative overflow-hidden rounded-xl bg-slate-50 border border-slate-100 p-2 flex items-center justify-between">
                    <div className="absolute top-0 left-0 h-full bg-amber-50/80" style={{ width: `${percent}%`, zIndex: 0 }} />
                    
                    <div className="flex items-center gap-2 relative z-10 min-w-0 pr-2">
                      <div className="w-5 h-5 rounded-md bg-white shadow-xs border border-slate-200/60 flex items-center justify-center text-[10px] font-black shrink-0" style={{ color: COLORS[index % COLORS.length] }}>
                        #{index + 1}
                      </div>
                      <span className="text-xs font-bold text-slate-800 truncate">{item.name}</span>
                    </div>
                    <div className="relative z-10 text-[11px] font-black text-slate-800 bg-white px-2 py-0.5 rounded-md border border-slate-200/60 shrink-0 shadow-2xs">
                      {item.qty} <span className="text-[9px] text-slate-400 font-bold">unit</span>
                    </div>
                  </div>
                );
              })}
              {bestSellers.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 py-6 text-xs">
                  Belum ada transaksi barang hari ini
                </div>
              )}
            </div>

            <div className="text-[10px] text-slate-400 flex justify-between items-center mt-1">
              <span>Akumulasi penjualan barang toko hari ini.</span>
            </div>
          </div>

        </div>
      ) : isLaundry ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          
          {/* Card 1: Antrean Cucian & Status Kanban */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Clock size={17} className="text-cyan-600" /> Antrean Cucian Aktif
              </h3>
              {(summary.laundryQueue || summary.kitchenQueue || 0) > 0 ? (
                <span className="px-2.5 py-0.5 rounded-full bg-cyan-100 text-cyan-800 font-black text-[10px] animate-pulse">
                  {summary.laundryQueue || summary.kitchenQueue || 0} Nota Antre
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px] border border-emerald-100">
                  Antrean Bersih
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 py-3 bg-cyan-50/40 rounded-xl border border-cyan-100 my-2 text-center">
              <div className="flex flex-col items-center justify-center p-2">
                <span className="text-xs font-bold text-amber-700">Antre Cuci</span>
                <span className="text-xl font-black text-amber-900 mt-0.5">
                  {summary.kitchenQueue || 0}
                </span>
                <span className="text-[9px] text-amber-600/80">Belum Dicuci</span>
              </div>
              <div className="flex flex-col items-center justify-center p-2 border-x border-cyan-100">
                <span className="text-xs font-bold text-cyan-700">Proses</span>
                <span className="text-xl font-black text-cyan-900 mt-0.5">
                  {summary.inProgressCount || 0}
                </span>
                <span className="text-[9px] text-cyan-600/80">Cuci / Kering</span>
              </div>
              <div className="flex flex-col items-center justify-center p-2">
                <span className="text-xs font-bold text-emerald-700">Siap Ambil</span>
                <span className="text-xl font-black text-emerald-900 mt-0.5">
                  {summary.readyCount || 0}
                </span>
                <span className="text-[9px] text-emerald-600/80">Di Rak Simpan</span>
              </div>
            </div>

            <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100 text-[11px]">
              <span className="text-slate-500 font-medium">Monitoring antrean &amp; mesin cuci</span>
              <button
                type="button"
                onClick={() => navigate('/laundry-kanban')}
                className="text-cyan-700 hover:text-cyan-900 font-bold flex items-center gap-1 hover:underline cursor-pointer"
              >
                <span>Papan Kanban</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          </div>

          {/* Card 2: Keterisian Rak Simpan Cucian */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Layers size={17} className="text-cyan-600" /> Keterisian Rak Cucian
              </h3>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] border border-slate-200">
                {summary.tableOccupancy?.occupied || 0}/{summary.tableOccupancy?.total || 10} Slot Rak
              </span>
            </div>

            <div className="flex flex-col justify-center items-center py-4 bg-slate-50 rounded-xl border border-slate-100 my-2">
              <div className="text-3xl font-black text-slate-900 tracking-tight">
                {summary.tableOccupancy?.percentage || 0}%
              </div>
              <div className="text-xs font-bold text-slate-500 mt-0.5">Kapasitas Rak Simpan Terpakai</div>

              <div className="w-44 h-2.5 rounded-full bg-slate-200 mt-3 overflow-hidden">
                <div 
                  className="h-full bg-cyan-600 rounded-full transition-all duration-500"
                  style={{ width: `${summary.tableOccupancy?.percentage || 0}%` }}
                />
              </div>
            </div>

            <div className="text-[11px] text-slate-500 flex justify-between items-center mt-2 px-1">
              <span>Slot Terisi: <strong className="text-slate-800">{summary.tableOccupancy?.occupied || 0} Rak</strong></span>
              <span>Slot Kosong: <strong className="text-emerald-600">{(summary.tableOccupancy?.total || 10) - (summary.tableOccupancy?.occupied || 0)} Rak</strong></span>
            </div>
          </div>

          {/* Card 3: Top Layanan Cuci Terlaris */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-2">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Award size={17} className="text-amber-500" /> Top Layanan Cuci Terlaris
              </h3>
              <span className="text-[10px] text-slate-400 font-semibold">Top 5</span>
            </div>

            <div className="flex flex-col gap-1.5 flex-1 justify-center my-1">
              {bestSellers.slice(0, 5).map((item, index) => {
                const maxQty = bestSellers[0]?.qty || 1;
                const percent = (item.qty / maxQty) * 100;
                
                return (
                  <div key={item.id} className="relative overflow-hidden rounded-xl bg-slate-50 border border-slate-100 p-2 flex items-center justify-between">
                    <div className="absolute top-0 left-0 h-full bg-cyan-50/70" style={{ width: `${percent}%`, zIndex: 0 }} />
                    
                    <div className="flex items-center gap-2 relative z-10 min-w-0 pr-2">
                      <div className="w-5 h-5 rounded-md bg-white shadow-xs border border-slate-200/60 flex items-center justify-center text-[10px] font-black shrink-0" style={{ color: COLORS[index % COLORS.length] }}>
                        #{index + 1}
                      </div>
                      <span className="text-xs font-bold text-slate-800 truncate">{item.name}</span>
                    </div>
                    <div className="relative z-10 text-[11px] font-black text-slate-800 bg-white px-2 py-0.5 rounded-md border border-slate-200/60 shrink-0 shadow-2xs">
                      {item.qty} <span className="text-[9px] text-slate-400 font-bold">order</span>
                    </div>
                  </div>
                );
              })}
              {bestSellers.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 py-6 text-xs">
                  Belum ada transaksi cucian hari ini
                </div>
              )}
            </div>

            <div className="text-[10px] text-slate-400 flex justify-between items-center mt-1">
              <span>Akumulasi transaksi kiloan &amp; satuan hari ini.</span>
            </div>
          </div>

        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          
          {/* Card 1: Kecepatan Dapur & Antrean KDS */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Clock size={17} className="text-indigo-600" /> Kecepatan Saji Dapur (KDS)
              </h3>
              {summary.kitchenQueue > 0 ? (
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-black text-[10px] animate-pulse">
                  {summary.kitchenQueue} Pesanan Antre
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px] border border-emerald-100">
                  Lancar
                </span>
              )}
            </div>

            <div className="flex items-center justify-around py-4 bg-slate-50 rounded-xl border border-slate-100 my-2">
              <div className="flex flex-col items-center justify-center">
                <div className="w-16 h-16 rounded-full flex flex-col items-center justify-center border-2 border-dashed border-slate-200" style={{ background: serviceSpeed.bg }}>
                  <div className="text-xl font-black" style={{ color: serviceSpeed.color }}>{summary.averageServiceTime}</div>
                  <div className="text-[9px] font-bold text-slate-500 uppercase -mt-0.5">Menit</div>
                </div>
                <div className="text-[11px] font-bold mt-1.5" style={{ color: serviceSpeed.color }}>{serviceSpeed.label}</div>
              </div>

              <div className="h-12 w-px bg-slate-200" />

              <div className="flex flex-col items-center justify-center text-center">
                <div className="text-2xl font-black text-slate-800">{summary.kitchenQueue || 0}</div>
                <div className="text-[10px] font-bold text-slate-400 uppercase mt-0.5">Sedang Dimasak</div>
                <div className="text-[10px] text-indigo-600 font-bold mt-1">Live Queue KDS</div>
              </div>
            </div>

            <div className="text-[10px] text-slate-400 leading-snug flex items-center gap-1.5 mt-2">
              <Utensils size={12} className="text-indigo-500 shrink-0" />
              <span>Rerata waktu dari order kasir hingga hidangan disajikan.</span>
            </div>
          </div>

          {/* Card 2: Live Keterisian Meja */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Users size={17} className="text-indigo-600" /> Keterisian Meja (Dine-In)
              </h3>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] border border-slate-200">
                {summary.tableOccupancy?.occupied}/{summary.tableOccupancy?.total} Meja
              </span>
            </div>

            <div className="flex flex-col justify-center items-center py-4 bg-slate-50 rounded-xl border border-slate-100 my-2">
              <div className="text-3xl font-black text-slate-900 tracking-tight">
                {summary.tableOccupancy?.percentage || 0}%
              </div>
              <div className="text-xs font-bold text-slate-500 mt-0.5">Tingkat Okupansi Meja Saat Ini</div>

              <div className="w-44 h-2.5 rounded-full bg-slate-200 mt-3 overflow-hidden">
                <div 
                  className="h-full bg-indigo-600 rounded-full transition-all duration-500"
                  style={{ width: `${summary.tableOccupancy?.percentage || 0}%` }}
                />
              </div>
            </div>

            <div className="text-[11px] text-slate-500 flex justify-between items-center mt-2 px-1">
              <span>Terisi: <strong className="text-slate-800">{summary.tableOccupancy?.occupied || 0} Meja</strong></span>
              <span>Kosong: <strong className="text-emerald-600">{(summary.tableOccupancy?.total || 0) - (summary.tableOccupancy?.occupied || 0)} Meja</strong></span>
            </div>
          </div>

          {/* Card 3: Top 5 Menu Paling Laris */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
            <div className="flex justify-between items-center mb-2">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Award size={17} className="text-amber-500" /> Top Menu Terlaris (Favorit)
              </h3>
              <span className="text-[10px] text-slate-400 font-semibold">Top 5</span>
            </div>

            <div className="flex flex-col gap-1.5 flex-1 justify-center my-1">
              {bestSellers.slice(0, 5).map((item, index) => {
                const maxQty = bestSellers[0]?.qty || 1;
                const percent = (item.qty / maxQty) * 100;
                
                return (
                  <div key={item.id} className="relative overflow-hidden rounded-xl bg-slate-50 border border-slate-100 p-2 flex items-center justify-between">
                    <div className="absolute top-0 left-0 h-full bg-indigo-50/70" style={{ width: `${percent}%`, zIndex: 0 }} />
                    
                    <div className="flex items-center gap-2 relative z-10 min-w-0 pr-2">
                      <div className="w-5 h-5 rounded-md bg-white shadow-xs border border-slate-200/60 flex items-center justify-center text-[10px] font-black shrink-0" style={{ color: COLORS[index % COLORS.length] }}>
                        #{index + 1}
                      </div>
                      <span className="text-xs font-bold text-slate-800 truncate">{item.name}</span>
                    </div>
                    <div className="relative z-10 text-[11px] font-black text-slate-800 bg-white px-2 py-0.5 rounded-md border border-slate-200/60 shrink-0 shadow-2xs">
                      {item.qty} <span className="text-[9px] text-slate-400 font-bold">porsi</span>
                    </div>
                  </div>
                );
              })}
              {bestSellers.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-slate-400 py-6 text-xs">
                  Belum ada penjualan menu hari ini
                </div>
              )}
            </div>

            <div className="text-[10px] text-slate-400 flex justify-between items-center mt-1">
              <span>Dihitung dari seluruh pesanan sukses hari ini.</span>
            </div>
          </div>

        </div>
      )}

      {/* ─── 5. ROW 4: KRU BERTUGAS & PERINGATAN STOK ─────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        
        {/* Crew on Duty (Live Attendance) */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
          <div className="flex justify-between items-center mb-3">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <UserCheck size={17} className="text-emerald-600" /> Staf Sedang Bertugas ({summary.crewOnDuty?.length || 0} Kru)
            </h3>
            <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
              Live Presensi
            </span>
          </div>

          <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
            {(!summary.crewOnDuty || summary.crewOnDuty.length === 0) ? (
              <div className="flex flex-col items-center justify-center py-8 text-slate-400 text-xs bg-slate-50 rounded-xl border border-slate-100">
                <Users size={24} className="text-slate-300 mb-1" />
                <span>Belum ada staf yang presensi masuk hari ini.</span>
              </div>
            ) : (
              summary.crewOnDuty.map((att: any) => {
                const clockInTime = att.clockIn ? new Date(att.clockIn).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';
                const isLate = att.status === 'TERLAMBAT' || (att.lateMinutes || 0) > 0;

                return (
                  <div key={att.id} className="flex justify-between items-center bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs hover:border-indigo-100 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-black flex items-center justify-center text-xs shrink-0">
                        {(att.user?.name || 'S').charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800">{att.user?.name || att.user?.username}</div>
                        <div className="text-[10px] text-slate-400 capitalize">
                          {att.shiftName || att.user?.role || staffRoleFallback} &bull; Masuk: {clockInTime}
                        </div>
                      </div>
                    </div>
                    <div>
                      {isLate ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-50 text-amber-700 border border-amber-200">
                          Telat {att.lateMinutes}m
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Tepat Waktu ✓
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Peringatan Stok Menipis */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 flex flex-col justify-between shadow-xs">
          <div className="flex justify-between items-center mb-3">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <AlertTriangle size={17} className="text-rose-600" /> {isRetail ? 'Peringatan Stok Menipis (Gudang/Rak)' : 'Peringatan Stok Menipis'}
            </h3>
            <span className="text-[10px] text-rose-700 font-bold bg-rose-50 px-2.5 py-0.5 rounded-full border border-rose-200">
              {summary.lowStockProducts?.length || 0} Item Kritis
            </span>
          </div>

          <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
            {(!summary.lowStockProducts || summary.lowStockProducts.length === 0) ? (
              <div className="flex flex-col items-center justify-center py-8 gap-1.5 bg-emerald-50/50 rounded-xl border border-emerald-100 text-center">
                <CheckCircle2 size={24} className="text-emerald-600" />
                <div className="text-xs font-bold text-emerald-950">
                  {isRetail ? 'Semua Stok Barang Dagangan &amp; Gudang Aman' : 'Semua Stok Bahan &amp; Produk Aman'}
                </div>
                <div className="text-[10px] text-emerald-700/80">
                  {isRetail ? 'Tidak ada produk atau stok barang yang perlu restock darurat.' : 'Tidak ada produk atau bahan yang perlu restock darurat.'}
                </div>
              </div>
            ) : (
              summary.lowStockProducts.map((p: LowStockProduct) => (
                <div key={p.id} className="flex items-center justify-between p-2.5 bg-rose-50/50 rounded-xl border border-rose-100 text-xs hover:bg-rose-50 transition-colors">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center text-rose-500 font-bold border border-rose-100 shrink-0">
                      <AlertTriangle size={15} />
                    </div>
                    <div>
                      <div className="font-bold text-slate-800">{p.name}</div>
                      <div className="text-[10px] text-rose-600 font-semibold">Sisa stok: {p.stock} item</div>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-700 border border-rose-200">
                    Kritis
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

      </div>

      {/* ─── 6. SAAS PLATFORM CONTROL PANEL (KHUSUS DEVELOPER & SUPERADMIN) ─── */}
      {Boolean((posContext?.user as any)?.isPlatformAdmin || posContext?.user?.role === 'SUPERADMIN') && (
        <div className="bg-gradient-to-br from-[#0b0f19] via-[#0f172a] to-[#1e1b4b] rounded-3xl border-2 border-indigo-500/30 p-6 sm:p-7 text-white shadow-2xl relative overflow-hidden mt-2">
          {/* Subtle Background Glow */}
          <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute bottom-0 left-0 w-64 h-64 bg-purple-600/10 rounded-full blur-2xl pointer-events-none" />

          {/* Header Bar Panel */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-800/80 relative z-10">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-indigo-600/30 border border-indigo-500/50 flex items-center justify-center text-indigo-400 shadow-inner">
                <Sliders size={24} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base sm:text-lg font-black text-white tracking-tight">SaaS Developer Control Panel</h3>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 uppercase tracking-wider flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> Live Cloud
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Konsol Pusat Manajemen Multi-Tenant, Paket Langganan, Billing Invoice, dan Database Server.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => navigate('/platform-admin')}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-xs flex items-center gap-2 shadow-lg shadow-indigo-600/30 transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
              >
                <Sparkles size={15} className="text-amber-300" />
                <span>Buka Master Control Plane</span>
                <ArrowUpRight size={15} />
              </button>
            </div>
          </div>

          {/* Feature Grid Shortcut */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 mt-5 relative z-10">
            
            <div 
              onClick={() => navigate('/platform-admin?tab=tenants')}
              className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800/60 transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-400 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <Building2 size={18} />
                </div>
                <ArrowUpRight size={15} className="text-slate-500 group-hover:text-indigo-400 transition-colors" />
              </div>
              <h4 className="text-xs font-black text-white group-hover:text-indigo-300 transition-colors">Direktori Tenant</h4>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">Kelola tenant kafe, bengkel, grosir, dan aktivasi merchant.</p>
            </div>

            <div 
              onClick={() => navigate('/platform-admin?tab=plans')}
              className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 hover:border-violet-500/50 hover:bg-slate-800/60 transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-violet-500/20 text-violet-400 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <Layers size={18} />
                </div>
                <ArrowUpRight size={15} className="text-slate-500 group-hover:text-violet-400 transition-colors" />
              </div>
              <h4 className="text-xs font-black text-white group-hover:text-violet-300 transition-colors">Paket &amp; Langganan</h4>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">Atur kuota outlet, user, produk, dan fitur tiap tier paket SaaS.</p>
            </div>

            <div 
              onClick={() => navigate('/platform-admin?tab=database')}
              className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 hover:border-emerald-500/50 hover:bg-slate-800/60 transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <Database size={18} />
                </div>
                <ArrowUpRight size={15} className="text-slate-500 group-hover:text-emerald-400 transition-colors" />
              </div>
              <h4 className="text-xs font-black text-white group-hover:text-emerald-300 transition-colors">Database &amp; Backup</h4>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">Metrik kapasitas PostgreSQL, pool health, dan trigger safe backup .sql.</p>
            </div>

            <div 
              onClick={() => navigate('/cabang')}
              className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 hover:border-amber-500/50 hover:bg-slate-800/60 transition-all cursor-pointer group"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <ShieldCheck size={18} />
                </div>
                <ArrowUpRight size={15} className="text-slate-500 group-hover:text-amber-400 transition-colors" />
              </div>
              <h4 className="text-xs font-black text-white group-hover:text-amber-300 transition-colors">Multi-Outlet Hub</h4>
              <p className="text-[11px] text-slate-400 mt-1 leading-snug">Pantau cabang merchant, aktivasi lisensi outlet, dan audit trail.</p>
            </div>

          </div>
        </div>
      )}

      {/* ─── 7. OFFLINE READINESS & SYNC HUB (DISIMPAN DI BAGIAN PALING BAWAH) ─── */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-4 sm:p-5 rounded-3xl border border-slate-800/80 shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4 mt-2">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border shadow-inner ${
            posContext?.isOnline 
              ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40' 
              : 'bg-rose-500/20 text-rose-400 border-rose-500/40 animate-pulse'
          }`}>
            {posContext?.isOnline ? <Wifi size={22} /> : <WifiOff size={22} />}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-extrabold tracking-tight text-white flex items-center gap-1.5">
                Kesiapan Mode Offline &amp; Sinkronisasi Lokal
              </h3>
              <span className={`text-[10px] px-2.5 py-0.5 rounded-full font-black uppercase tracking-wider ${
                posContext?.isOnline 
                  ? 'bg-emerald-500/30 text-emerald-300 border border-emerald-500/40' 
                  : 'bg-rose-500/30 text-rose-300 border border-rose-500/40 animate-pulse'
              }`}>
                {posContext?.isOnline ? '🌐 Cloud SaaS Aktif' : '⚠️ Mode Offline (Lokal)'}
              </span>
              {Boolean(posContext?.offlineQueueCount && posContext.offlineQueueCount > 0) && (
                <span className="text-[10px] px-2 py-0.5 rounded-full font-black bg-amber-400 text-slate-950 animate-bounce">
                  {posContext?.offlineQueueCount} Transaksi Menunggu Sync
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-1 max-w-2xl leading-relaxed">
              Sistem kasir tetap dapat memproses penjualan &amp; cetak struk tanpa internet dengan database <strong>IndexedDB lokal</strong>. Data otomatis tersinkron ke cloud server saat koneksi internet pulih.
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap shrink-0">
          <button
            type="button"
            onClick={handleQuickPreCache}
            disabled={!posContext?.isOnline || isPreCaching}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white text-xs font-bold transition-all active:scale-95 disabled:opacity-40 cursor-pointer shadow-xs"
            title="Unduh seluruh produk, kategori, dan master data ke cache memori browser"
          >
            <Download size={14} className={isPreCaching ? 'animate-spin' : ''} />
            <span>{isPreCaching ? 'Mengunduh...' : 'Pre-Cache Katalog'}</span>
          </button>

          <button
            type="button"
            onClick={() => setIsOfflinePanelOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black transition-all active:scale-95 cursor-pointer shadow-xs"
          >
            <HardDrive size={14} />
            <span>Buka Hub Offline</span>
          </button>
        </div>
      </div>

      {/* Modal Buka/Tutup Shift Kasir */}
      <OpenShiftModal
        isOpen={isShiftModalOpen}
        mode={shiftModalMode}
        onClose={() => setIsShiftModalOpen(false)}
        onSuccess={() => {
          setIsShiftModalOpen(false);
          posContext?.fetchActiveShift();
          fetchAnalytics();
        }}
      />

      {/* Global Offline Hub & Sync Monitoring Modal */}
      {isOfflinePanelOpen && (
        <OfflineSyncPanel onClose={() => setIsOfflinePanelOpen(false)} />
      )}

      {/* Cafe Self-Serve Setup Wizard Modal */}
      <CafeSetupWizardModal
        isOpen={isSetupWizardOpen}
        onClose={() => setIsSetupWizardOpen(false)}
        initialSettings={posContext?.settings}
        onCompleted={() => {
          posContext?.fetchSettings?.();
          fetchAnalytics();
        }}
      />

    </div>
  );
};

export default DashboardView;
