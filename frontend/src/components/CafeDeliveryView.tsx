import React, { useState, useEffect, useContext, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Truck,
  Bike,
  MapPin,
  Phone,
  Clock,
  CheckCircle2,
  QrCode,
  Printer,
  MessageCircle,
  Edit3,
  RefreshCw,
  Search,
  Wallet,
  ExternalLink,
  Download,
  X,
  Banknote,
  CreditCard,
  AlertCircle,
  Package,
  Plus,
  ChevronRight,
  Check,
  User,
  Receipt,
  Info,
  Filter
} from 'lucide-react';
import { POSContext } from '../context/POSContext';
import useSocket from '../hooks/useSocket';
import { toast } from '../utils/alert';
import { safeOpenExternalUrl } from '../utils/htmlSanitizer';
import { generateWhatsAppReceiptUrl } from '../utils/receiptFormatter';
import ReceiptPrinter from './ReceiptPrinter';
import LocalQRCode, { downloadLocalQrPng } from './LocalQRCode';

const DELIVERY_STEPS = [
  { key: 'PENDING', label: 'Menunggu', short: 'Menunggu' },
  { key: 'COOKING', label: 'Dimasak', short: 'Dimasak' },
  { key: 'READY', label: 'Siap Antar', short: 'Siap Antar' },
  { key: 'ON_DELIVERY', label: 'Diantar', short: 'Diantar' },
  { key: 'DELIVERED', label: 'Selesai', short: 'Selesai' }
];

const fmt = (val: number) => `Rp ${Math.round(Number(val) || 0).toLocaleString('id-ID')}`;

const formatElapsed = (dateInput: string | Date) => {
  const diffMin = Math.max(0, Math.floor((Date.now() - new Date(dateInput).getTime()) / 60000));
  if (diffMin < 1) return { label: 'Baru saja', isLate: false };
  if (diffMin < 60) return { label: `${diffMin} mnt lalu`, isLate: diffMin >= 30 };
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return { label: m > 0 ? `${h}j ${m}m lalu` : `${h} jam lalu`, isLate: true };
};

const normalizeWaPhone = (raw?: string) => {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  return digits;
};

const getInitials = (name?: string) => {
  const clean = String(name || '').trim();
  if (!clean || clean.toLowerCase().includes('belum')) return '?';
  const parts = clean.split(/\s+/);
  return (parts[0]?.[0] || '') + (parts[1]?.[0] || '');
};

const CafeDeliveryView: React.FC = () => {
  const posContext = useContext(POSContext);
  const navigate = useNavigate();
  const socket = useSocket();

  const [orders, setOrders] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({
    activeCount: 0,
    pendingCount: 0,
    cookingCount: 0,
    readyCount: 0,
    onDeliveryCount: 0,
    deliveredTodayCount: 0,
    codUnpaidCount: 0,
    codUnpaidTotal: 0,
    qrisPendingCount: 0,
    qrisPendingTotal: 0,
    internalDeliveryFeeToday: 0,
    externalDeliveryFeeToday: 0,
    internalDeliveryFeePending: 0,
    externalDeliveryFeePending: 0,
    courierSettlements: []
  });
  const [filter, setFilter] = useState<'active' | 'cod_unpaid' | 'delivered' | 'all'>('active');
  const [courierTypeFilter, setCourierTypeFilter] = useState<'ALL' | 'INTERNAL' | 'EXTERNAL'>('ALL');
  const [selectedCourierName, setSelectedCourierName] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Print receipt state
  const [printOrder, setPrintOrder] = useState<any | null>(null);

  // Edit Ongkir / Courier modal state
  const [editTarget, setEditTarget] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({
    deliveryFee: 0,
    courierType: 'INTERNAL' as 'INTERNAL' | 'EXTERNAL',
    courierName: '',
    courierPhone: '',
    deliveryAddress: '',
    deliveryNotes: ''
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Settle COD / Payment modal state
  const [settleTarget, setSettleTarget] = useState<{
    orderIds: number[];
    title: string;
    totalCollect: number;
    externalFee: number;
    netToCafe: number;
    isBatch?: boolean;
  } | null>(null);
  const [settleMethod, setSettleMethod] = useState<'Cash' | 'QRIS' | 'Transfer'>('Cash');
  const [settleMarkDelivered, setSettleMarkDelivered] = useState(true);
  const [settling, setSettling] = useState(false);

  // Dynamic QRIS modal state
  const [qrisModalOrder, setQrisModalOrder] = useState<any | null>(null);
  const [qrisPayload, setQrisPayload] = useState<any | null>(null);
  const [qrisLoading, setQrisLoading] = useState(false);

  const fetchQueue = useCallback(async (isManual = false) => {
    if (!posContext?.token) return;
    if (isManual) setRefreshing(true);
    try {
      const params = new URLSearchParams({ filter });
      if (search.trim()) params.set('search', search.trim());
      const res = await fetch(`/api/orders/delivery-queue?${params.toString()}`, {
        headers: { Authorization: `Bearer ${posContext.token}` }
      });
      if (!res.ok) throw new Error('Gagal memuat antrean delivery');
      const data = await res.json();
      setOrders(Array.isArray(data.orders) ? data.orders : []);
      if (data.summary) setSummary(data.summary);
    } catch (err: any) {
      console.error('Fetch delivery queue error:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [posContext?.token, filter, search]);

  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  useEffect(() => {
    if (!posContext?.token) return;
    const onRefresh = () => fetchQueue();
    socket.on('order:new', onRefresh);
    socket.on('order:delivery_updated', onRefresh);
    socket.on('order:paid', onRefresh);
    socket.on('order:void', onRefresh);
    return () => {
      socket.off('order:new', onRefresh);
      socket.off('order:delivery_updated', onRefresh);
      socket.off('order:paid', onRefresh);
      socket.off('order:void', onRefresh);
    };
  }, [socket, posContext?.token, fetchQueue]);

  const displayedOrders = useMemo(() => {
    return orders.filter((o) => {
      const cType = String(o.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL';
      if (courierTypeFilter !== 'ALL' && cType !== courierTypeFilter) return false;
      if (selectedCourierName) {
        const cName = (o.courierName || 'Belum Ditugaskan').trim().toLowerCase();
        if (cName !== selectedCourierName.toLowerCase()) return false;
      }
      return true;
    });
  }, [orders, courierTypeFilter, selectedCourierName]);

  const handleUpdateStatus = async (orderId: number, nextStatus: string) => {
    if (!posContext?.token) return;
    setBusyId(orderId);
    try {
      const res = await fetch(`/api/orders/${orderId}/delivery-status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({ deliveryStatus: nextStatus })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memperbarui status');
      toast('Status pengantaran diperbarui!', 'success');
      fetchQueue();
    } catch (err: any) {
      toast(err.message || 'Gagal memperbarui status', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openEditModal = (order: any) => {
    setEditTarget(order);
    setEditForm({
      deliveryFee: Math.max(0, Number(order.deliveryFee || 0)),
      courierType: String(order.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL' ? 'EXTERNAL' : 'INTERNAL',
      courierName: order.courierName || '',
      courierPhone: order.courierPhone || '',
      deliveryAddress: order.deliveryAddress || '',
      deliveryNotes: order.deliveryNotes || ''
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || !posContext?.token) return;
    setSavingEdit(true);
    try {
      const payload: any = {
        courierType: editForm.courierType,
        courierName: editForm.courierName,
        courierPhone: editForm.courierPhone,
        deliveryAddress: editForm.deliveryAddress,
        deliveryNotes: editForm.deliveryNotes
      };
      if (editTarget.status === 'Pending') {
        payload.deliveryFee = Math.max(0, Math.round(Number(editForm.deliveryFee) || 0));
      }
      const res = await fetch(`/api/orders/${editTarget.id}/delivery-status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan perubahan');
      toast('Detail delivery & ongkir diperbarui!', 'success');
      setEditTarget(null);
      fetchQueue();
    } catch (err: any) {
      toast(err.message || 'Gagal memperbarui delivery', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleOpenQrisModal = async (order: any) => {
    if (!posContext?.token) return;
    setQrisModalOrder(order);
    setQrisPayload(null);
    setQrisLoading(true);
    try {
      const res = await fetch('/api/payments/pos/generate-qris', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({ orderId: order.id })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat QRIS Dinamis');
      setQrisPayload(json);
    } catch (err: any) {
      toast(err.message || 'Gagal memuat QRIS Dinamis', 'error');
      setQrisModalOrder(null);
    } finally {
      setQrisLoading(false);
    }
  };

  const handleMidtransCharge = async (orderId: number) => {
    if (!posContext?.token) return;
    try {
      const res = await fetch('/api/payments/pos/charge-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({ orderId })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuka Midtrans');
      if (json.snapRedirectUrl) {
        safeOpenExternalUrl(json.snapRedirectUrl);
        toast('Halaman pembayaran Midtrans dibuka!', 'success');
      }
    } catch (err: any) {
      toast(err.message || 'Gagal membuka Midtrans Snap', 'error');
    }
  };

  const handleConfirmSettle = async () => {
    if (!settleTarget || !posContext?.token) return;
    setSettling(true);
    try {
      const idPath = settleTarget.orderIds.join(',');
      const res = await fetch(`/api/orders/${idPath}/payment`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({
          paymentMethod: settleMethod,
          markDelivered: settleMarkDelivered
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal melunasi pesanan COD');
      toast(
        settleTarget.isBatch
          ? `Setoran ${settleTarget.orderIds.length} pesanan COD berhasil dilunasi!`
          : 'Pembayaran Delivery berhasil dilunasi!',
        'success'
      );
      setSettleTarget(null);
      fetchQueue();
    } catch (err: any) {
      toast(err.message || 'Gagal melunasi pesanan', 'error');
    } finally {
      setSettling(false);
    }
  };

  const handleSendWA = (order: any) => {
    const phone = order.customerPhone || order.customer?.phone || '';
    const url = generateWhatsAppReceiptUrl(
      phone,
      {
        ...order,
        isPaid: order.status === 'Paid',
        items: (order.items || []).map((it: any) => ({
          name: it.product?.name || it.name,
          qty: it.qty,
          price: it.price,
          notes: it.notes
        }))
      },
      posContext?.settings
    );
    safeOpenExternalUrl(url);
  };

  const handleChatCourier = (phone?: string, orderNumber?: string) => {
    const digits = normalizeWaPhone(phone);
    if (!digits) return;
    const text = orderNumber
      ? encodeURIComponent(`Halo, mohon update pengantaran pesanan #${orderNumber}.`)
      : '';
    safeOpenExternalUrl(`https://wa.me/${digits}${text ? `?text=${text}` : ''}`);
  };

  const unpaidTotal = (summary.codUnpaidTotal || 0) + (summary.qrisPendingTotal || 0);
  const unpaidCount = (summary.codUnpaidCount || 0) + (summary.qrisPendingCount || 0);
  const courierSettlements = Array.isArray(summary.courierSettlements) ? summary.courierSettlements : [];

  return (
    <div className="p-3 sm:p-6 w-full flex-1 flex flex-col bg-slate-50/60 text-slate-800 min-h-0 pb-28 sm:pb-8 gap-4">
      {/* 1. Full-Width Header Banner */}
      <div className="bg-white p-3.5 sm:p-5 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl sm:rounded-2xl bg-gradient-to-tr from-indigo-600 to-violet-500 text-white flex items-center justify-center shrink-0 shadow-md shadow-indigo-500/20">
            <Bike className="w-5 h-5 sm:w-6 sm:h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base sm:text-xl font-black text-slate-900 tracking-tight">
                Antrean Delivery &amp; Setoran COD
              </h1>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200/80 uppercase tracking-wide">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Live Sync
              </span>
            </div>
            <p className="hidden sm:block text-xs text-slate-500 mt-0.5 leading-snug">
              Kelola status pengantaran kurir, sesuaikan ongkir sebelum lunas, cetak struk COD/QRIS, dan rekonsiliasi setoran kurir.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 self-stretch lg:self-auto">
          <button
            type="button"
            onClick={() => fetchQueue(true)}
            className="flex-1 lg:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 hover:border-indigo-300 text-xs font-bold text-slate-700 shadow-2xs transition active:scale-95"
          >
            <RefreshCw size={14} className={refreshing || loading ? 'animate-spin text-indigo-600' : 'text-slate-500'} />
            <span>Muat Ulang</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/pos?orderType=Delivery')}
            className="flex-1 lg:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-700 hover:to-indigo-800 text-white text-xs font-black shadow-md shadow-indigo-500/25 transition active:scale-95"
          >
            <Plus size={15} />
            <span>Order Delivery</span>
          </button>
        </div>
      </div>

      {/* 2. Full-Width 4-Column KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        {/* KPI 1: Delivery Aktif */}
        <button
          type="button"
          onClick={() => setFilter('active')}
          className={`text-left p-3.5 sm:p-4 rounded-2xl bg-gradient-to-br from-indigo-500/10 via-indigo-500/5 to-white border shadow-xs transition hover:border-indigo-300 flex flex-col justify-between ${
            filter === 'active' ? 'border-indigo-300 ring-2 ring-indigo-500/15' : 'border-indigo-200/70'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] sm:text-[11px] font-black uppercase text-indigo-900 flex items-center gap-1.5 tracking-wider truncate">
              <Truck size={13} className="text-indigo-600 shrink-0" />
              Delivery Aktif
            </span>
            <span className="hidden sm:inline-block text-[9px] font-extrabold px-1.5 py-0.5 rounded-md bg-indigo-100 text-indigo-800 border border-indigo-200 shrink-0">
              Diantar: {summary.onDeliveryCount || 0}
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 my-0.5 tracking-tight">
            {summary.activeCount || 0} <span className="text-xs font-bold text-slate-400">pesanan</span>
          </div>
          <div className="text-[10px] sm:text-[11px] pt-2 mt-1.5 border-t border-indigo-200/60 font-semibold text-slate-600 flex items-center justify-between gap-2 truncate">
            <span>Menunggu: <strong className="text-slate-900">{summary.pendingCount || 0}</strong></span>
            <span>Dimasak: <strong className="text-slate-900">{summary.cookingCount || 0}</strong></span>
            <span className="hidden sm:inline">Siap: <strong className="text-indigo-700">{summary.readyCount || 0}</strong></span>
          </div>
        </button>

        {/* KPI 2: COD / QRIS Belum Lunas */}
        <button
          type="button"
          onClick={() => setFilter('cod_unpaid')}
          className={`text-left p-3.5 sm:p-4 rounded-2xl border shadow-xs transition flex flex-col justify-between ${
            unpaidCount > 0
              ? 'bg-gradient-to-br from-amber-500/15 via-amber-500/5 to-white border-amber-300 ring-1 ring-amber-200 hover:border-amber-400'
              : 'bg-white border-slate-200/80 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] sm:text-[11px] font-black uppercase text-amber-900 flex items-center gap-1.5 tracking-wider truncate">
              <Wallet size={13} className="text-amber-600 shrink-0" />
              COD / QRIS Pending
            </span>
            {unpaidCount > 0 ? (
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-amber-600 text-white shadow-2xs shrink-0">
                {unpaidCount} Belum Lunas
              </span>
            ) : (
              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0">
                Semua Lunas
              </span>
            )}
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 my-0.5 tracking-tight truncate">
            {fmt(unpaidTotal)}
          </div>
          <div className="text-[10px] sm:text-[11px] pt-2 mt-1.5 border-t border-amber-200/60 font-semibold text-amber-900/80 flex items-center justify-between gap-1">
            <span className="truncate">
              <strong>{summary.codUnpaidCount || 0}</strong> COD • <strong>{summary.qrisPendingCount || 0}</strong> QRIS
            </span>
            {unpaidCount > 0 && (
              <span className="text-[10px] font-black text-amber-700 flex items-center shrink-0">
                Lihat <ChevronRight size={11} />
              </span>
            )}
          </div>
        </button>

        {/* KPI 3: Ongkir Internal (Kas Kafe) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-br from-emerald-500/10 via-emerald-500/5 to-white border border-emerald-200/80 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] sm:text-[11px] font-black uppercase text-emerald-900 flex items-center gap-1.5 tracking-wider truncate">
              <Banknote size={13} className="text-emerald-600 shrink-0" />
              Ongkir Internal
            </span>
            <span className="hidden sm:inline-block text-[9px] font-extrabold px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
              Kas Kafe
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 my-0.5 tracking-tight truncate">
            {fmt(summary.internalDeliveryFeeToday)}
          </div>
          <div className="text-[10px] sm:text-[11px] pt-2 mt-1.5 border-t border-emerald-200/60 font-semibold flex items-center justify-between gap-1">
            {(summary.internalDeliveryFeePending || 0) > 0 ? (
              <span className="text-amber-700 truncate">
                Menunggu COD: <strong>{fmt(summary.internalDeliveryFeePending)}</strong>
              </span>
            ) : (
              <span className="text-emerald-800/80 truncate">Terpisah dari omzet menu</span>
            )}
            <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded shrink-0">
              Lunas
            </span>
          </div>
        </div>

        {/* KPI 4: Ongkir Eksternal (Titipan) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-br from-slate-200/50 via-slate-50 to-white border border-slate-200/90 shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] sm:text-[11px] font-black uppercase text-slate-700 flex items-center gap-1.5 tracking-wider truncate">
              <Package size={13} className="text-slate-500 shrink-0" />
              Ongkir Eksternal
            </span>
            <span className="hidden sm:inline-block text-[9px] font-extrabold px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
              Di Luar Laci
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 my-0.5 tracking-tight truncate">
            {fmt(summary.externalDeliveryFeeToday)}
          </div>
          <div className="text-[10px] sm:text-[11px] pt-2 mt-1.5 border-t border-slate-200/70 font-semibold text-slate-500 flex items-center justify-between gap-1">
            {(summary.externalDeliveryFeePending || 0) > 0 ? (
              <span className="text-amber-700 truncate">
                Titipan aktif: <strong>{fmt(summary.externalDeliveryFeePending)}</strong>
              </span>
            ) : (
              <span className="truncate">Hak kurir / ojol</span>
            )}
            <span className="text-[9px] font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">
              Titipan
            </span>
          </div>
        </div>
      </div>

      {/* 3. Main 2-Column Command-Center Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 sm:gap-5 items-start">
        {/* LEFT COLUMN: Filter Bar + Order Queue */}
        <div className="xl:col-span-8 2xl:col-span-9 space-y-4">
          {/* Filter & Search Toolbar Card */}
          <div className="bg-white rounded-2xl p-3 sm:p-3.5 border border-slate-200/80 shadow-xs flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
              {[
                { key: 'active', label: 'Aktif', count: summary.activeCount || 0 },
                { key: 'cod_unpaid', label: 'Belum Lunas', count: unpaidCount },
                { key: 'delivered', label: 'Selesai', count: summary.deliveredTodayCount || 0 },
                { key: 'all', label: 'Semua Hari Ini', count: null }
              ].map((tab) => {
                const active = filter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(tab.key as any)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition flex items-center gap-1.5 border ${
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm shadow-indigo-500/20'
                        : 'bg-slate-50/80 text-slate-600 border-slate-200/80 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== null && (
                      <span
                        className={`text-[10px] font-black px-1.5 py-0.2 rounded-full ${
                          active ? 'bg-white/20 text-white' : 'bg-white text-slate-700 border border-slate-200'
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              {/* Courier Type Segmented Pill */}
              <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/70 shrink-0">
                {[
                  { key: 'ALL', label: 'Semua' },
                  { key: 'INTERNAL', label: 'Internal' },
                  { key: 'EXTERNAL', label: 'Eksternal' }
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setCourierTypeFilter(opt.key as any)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                      courierTypeFilter === opt.key
                        ? 'bg-white text-indigo-700 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Search Input */}
              <div className="relative flex-1 sm:w-64">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nota, pelanggan, alamat, kurir..."
                  className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-50/70 border border-slate-200 text-xs font-medium outline-none focus:bg-white focus:border-indigo-400 transition"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    title="Hapus pencarian"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Active Courier Filter Indicator */}
          {selectedCourierName && (
            <div className="flex items-center justify-between px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
              <span className="flex items-center gap-1.5 font-semibold">
                <Filter size={13} className="text-indigo-600" />
                Menampilkan pesanan kurir: <strong className="font-black">{selectedCourierName}</strong>
              </span>
              <button
                type="button"
                onClick={() => setSelectedCourierName(null)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-indigo-200 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
              >
                <X size={12} /> Tampilkan Semua
              </button>
            </div>
          )}

          {/* Delivery Orders Feed */}
          {loading ? (
            <div className="bg-white rounded-2xl p-14 text-center border border-slate-200/80 shadow-xs flex flex-col items-center gap-3 text-slate-400">
              <div className="w-8 h-8 border-2 border-slate-200 border-t-indigo-600 rounded-full animate-spin" />
              <span className="text-xs font-bold">Memuat antrean pengantaran...</span>
            </div>
          ) : displayedOrders.length === 0 ? (
            <div className="bg-white rounded-2xl p-12 text-center border border-slate-200/80 shadow-xs space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <Bike size={28} />
              </div>
              <div>
                <div className="font-black text-slate-800 text-sm">
                  Belum ada pesanan Delivery di kategori ini
                </div>
                <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                  Klik tombol <strong>Order Delivery</strong> di kanan atas atau pilih mode <strong>Delivery</strong> di Kasir POS untuk mencatat pengantaran, ongkir, COD, dan QRIS.
                </p>
              </div>
              <div className="pt-1 flex items-center justify-center gap-2">
                {(selectedCourierName || courierTypeFilter !== 'ALL' || search) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCourierName(null);
                      setCourierTypeFilter('ALL');
                      setSearch('');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
                  >
                    Reset Filter
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate('/pos?orderType=Delivery')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition"
                >
                  <Plus size={14} /> Buat Order Delivery
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              {displayedOrders.map((order) => {
                const isPaid = order.status === 'Paid';
                const isQrisPending = !isPaid && order.paymentMethod === 'QRIS_PENDING';
                const ds = String(order.deliveryStatus || 'PENDING').toUpperCase();
                const stepIndex = Math.max(0, DELIVERY_STEPS.findIndex((s) => s.key === ds));
                const nextStep = stepIndex < DELIVERY_STEPS.length - 1 ? DELIVERY_STEPS[stepIndex + 1] : null;
                const fee = Math.max(0, Number(order.deliveryFee || 0));
                const subtotal = Number(order.subtotal || 0);
                const tax = Number(order.tax || 0);
                const serviceCharge = Number(order.serviceCharge || 0);
                const discount = Number(order.discount || 0);
                const total = Number(order.total || 0);
                const isExternal = String(order.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL';
                const netCafe = isExternal ? Math.max(0, total - fee) : total;
                const elapsed = formatElapsed(order.createdAt);
                const timeStr = new Date(order.createdAt).toLocaleTimeString('id-ID', {
                  hour: '2-digit',
                  minute: '2-digit'
                });
                const hasCourier = Boolean(order.courierName && String(order.courierName).trim());

                return (
                  <div
                    key={order.id}
                    className={`bg-white rounded-2xl border shadow-xs overflow-hidden transition hover:shadow-md ${
                      !isPaid
                        ? isQrisPending
                          ? 'border-indigo-200/90 ring-1 ring-indigo-100'
                          : 'border-amber-200/90 ring-1 ring-amber-100'
                        : 'border-slate-200/90'
                    }`}
                  >
                    {/* Card Header Strip */}
                    <div
                      className={`px-4 sm:px-5 py-3 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                        !isPaid
                          ? isQrisPending
                            ? 'bg-indigo-50/50 border-indigo-100'
                            : 'bg-amber-50/55 border-amber-100'
                          : 'bg-slate-50/70 border-slate-100'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-black text-sm sm:text-base text-slate-900 tracking-tight">
                          #{order.orderNumber}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black tracking-wide uppercase ${
                            isPaid
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              : isQrisPending
                              ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                              : 'bg-amber-100 text-amber-900 border border-amber-200'
                          }`}
                        >
                          {isPaid
                            ? `LUNAS • ${order.paymentMethod || 'Tunai'}`
                            : isQrisPending
                            ? 'MENUNGGU QRIS'
                            : 'BELUM LUNAS • COD'}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            !isPaid && ds !== 'DELIVERED' && elapsed.isLate
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-white text-slate-500 border-slate-200'
                          }`}
                        >
                          <Clock size={10} />
                          {timeStr} • {elapsed.label}
                        </span>
                      </div>

                      <div className="flex items-center sm:justify-end gap-2.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                            isExternal
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                          }`}
                        >
                          Ongkir: {fee > 0 ? fmt(fee) : 'Gratis'} ({isExternal ? 'Titipan' : 'Internal'})
                        </span>
                        <div className="text-right">
                          <div className="text-base sm:text-lg font-black text-slate-900 leading-none">
                            {fmt(total)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Card Main Content */}
                    <div className="p-4 sm:p-5 space-y-4">
                      {/* 2-Col Structured Details: Left = Address & Items, Right = Courier & Price Breakdown */}
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
                        {/* Left 7 Cols: Address + Menu Items */}
                        <div className="md:col-span-7 space-y-3">
                          {/* Destination Box */}
                          <div className="bg-slate-50/90 rounded-xl p-3 border border-slate-200/70 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 text-xs font-black text-slate-800 truncate">
                                <User size={13} className="text-indigo-500 shrink-0" />
                                <span className="truncate">{order.customerName || 'Pelanggan Umum'}</span>
                              </div>
                              {order.customerPhone && (
                                <button
                                  type="button"
                                  onClick={() => handleSendWA(order)}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200/80 shrink-0"
                                >
                                  <Phone size={10} /> {order.customerPhone}
                                </button>
                              )}
                            </div>
                            <div className="flex items-start gap-1.5 text-xs text-slate-700">
                              <MapPin size={14} className="text-rose-500 mt-0.5 shrink-0" />
                              <div className="leading-snug">
                                <span className="font-semibold text-slate-800">
                                  {order.deliveryAddress || 'Alamat pengantaran belum diisi'}
                                </span>
                                {order.deliveryNotes && (
                                  <div className="text-[11px] text-slate-500 italic mt-0.5">
                                    Patokan: {order.deliveryNotes}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Ordered Menu Items */}
                          <div className="rounded-xl border border-slate-200/70 overflow-hidden">
                            <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-500">
                              <span className="flex items-center gap-1">
                                <Receipt size={11} /> Daftar Pesanan ({(order.items || []).reduce((s: number, it: any) => s + (it.qty || 0), 0)} item)
                              </span>
                              <span>Subtotal</span>
                            </div>
                            <div className="divide-y divide-slate-100 max-h-36 overflow-y-auto px-3">
                              {(order.items || []).map((it: any, idx: number) => (
                                <div key={idx} className="py-2 flex items-start justify-between gap-3 text-xs">
                                  <div className="min-w-0">
                                    <span className="inline-flex items-center justify-center min-w-[22px] px-1 py-0.2 rounded bg-indigo-50 text-indigo-700 font-black text-[11px] mr-1.5">
                                      {it.qty}x
                                    </span>
                                    <span className="font-semibold text-slate-800">{it.product?.name || 'Item'}</span>
                                    {it.notes && (
                                      <div className="text-[11px] text-slate-400 italic pl-7">Catatan: {it.notes}</div>
                                    )}
                                  </div>
                                  <span className="font-bold text-slate-800 shrink-0">
                                    {fmt(it.subtotal || it.price * it.qty)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Right 5 Cols: Courier Info + Transparent Cost Breakdown */}
                        <div className="md:col-span-5 flex flex-col gap-3">
                          {/* Courier Box */}
                          <div className="bg-slate-50/90 rounded-xl p-3 border border-slate-200/70 flex items-center justify-between gap-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className={`w-9 h-9 rounded-xl font-black text-xs flex items-center justify-center uppercase shrink-0 ${
                                  !hasCourier
                                    ? 'bg-slate-200 text-slate-500'
                                    : isExternal
                                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                    : 'bg-indigo-100 text-indigo-700 border border-indigo-200'
                                }`}
                              >
                                {getInitials(order.courierName)}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-xs font-black text-slate-900 truncate">
                                    {hasCourier ? order.courierName : 'Belum ada kurir'}
                                  </span>
                                  <span
                                    className={`text-[9px] font-black px-1.5 py-0.2 rounded-full uppercase shrink-0 ${
                                      isExternal
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-indigo-100 text-indigo-700'
                                    }`}
                                  >
                                    {isExternal ? 'Eksternal' : 'Internal'}
                                  </span>
                                </div>
                                {order.courierPhone ? (
                                  <button
                                    type="button"
                                    onClick={() => handleChatCourier(order.courierPhone, order.orderNumber)}
                                    className="text-[11px] text-emerald-700 hover:underline font-semibold flex items-center gap-1 mt-0.5"
                                  >
                                    <MessageCircle size={11} /> {order.courierPhone}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(order)}
                                    className="text-[11px] text-indigo-600 hover:underline font-bold mt-0.5"
                                  >
                                    {hasCourier ? '+ Tambah HP kurir' : '+ Tugaskan kurir'}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Transparent Tagihan Breakdown */}
                          <div className="bg-slate-50/70 rounded-xl p-3 border border-slate-200/70 text-[11px] space-y-1 flex-1 flex flex-col justify-between">
                            <div className="space-y-1">
                              <div className="flex justify-between text-slate-600">
                                <span>Subtotal Menu</span>
                                <span className="font-semibold text-slate-800">{fmt(subtotal)}</span>
                              </div>
                              {discount > 0 && (
                                <div className="flex justify-between text-rose-600">
                                  <span>Diskon</span>
                                  <span className="font-semibold">-{fmt(discount)}</span>
                                </div>
                              )}
                              {tax > 0 && (
                                <div className="flex justify-between text-slate-600">
                                  <span>PPN / Pajak</span>
                                  <span className="font-semibold text-slate-800">{fmt(tax)}</span>
                                </div>
                              )}
                              {serviceCharge > 0 && (
                                <div className="flex justify-between text-slate-600">
                                  <span>Biaya Layanan</span>
                                  <span className="font-semibold text-slate-800">{fmt(serviceCharge)}</span>
                                </div>
                              )}
                              <div className="flex justify-between text-indigo-700 font-semibold">
                                <span>Ongkir ({isExternal ? 'Titipan' : 'Internal'})</span>
                                <span>{fee > 0 ? fmt(fee) : 'Gratis'}</span>
                              </div>
                            </div>
                            <div className="flex justify-between items-center pt-1.5 mt-1 border-t border-slate-200 text-xs font-black text-slate-900">
                              <span>Total Tagihan</span>
                              <span className="text-sm">{fmt(total)}</span>
                            </div>
                            {isExternal && fee > 0 && (
                              <div className="flex justify-between text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-1 rounded-lg border border-emerald-200/70 mt-1">
                                <span>Netto Kas Kafe</span>
                                <span>{fmt(netCafe)}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Connected 5-Stage Visual Delivery Stepper */}
                      <div className="pt-1">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                          <div className="flex-1 grid grid-cols-5 gap-1.5">
                            {DELIVERY_STEPS.map((st, idx) => {
                              const isCompleted = idx < stepIndex || (ds === 'DELIVERED' && idx === stepIndex);
                              const isCurrent = st.key === ds;
                              return (
                                <button
                                  key={st.key}
                                  type="button"
                                  disabled={busyId === order.id}
                                  onClick={() => handleUpdateStatus(order.id, st.key)}
                                  className={`group relative py-2 px-1.5 rounded-xl text-[11px] font-bold transition border flex items-center justify-center gap-1 ${
                                    isCurrent
                                      ? ds === 'DELIVERED'
                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm shadow-emerald-500/20'
                                        : 'bg-indigo-600 text-white border-indigo-600 shadow-sm shadow-indigo-500/20'
                                      : isCompleted
                                      ? 'bg-indigo-50/90 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                                      : 'bg-white text-slate-400 border-slate-200 hover:border-indigo-300 hover:text-slate-700'
                                  }`}
                                >
                                  {isCompleted && !isCurrent ? (
                                    <Check size={12} className="shrink-0 text-indigo-600" />
                                  ) : isCurrent && ds === 'DELIVERED' ? (
                                    <CheckCircle2 size={12} className="shrink-0" />
                                  ) : (
                                    <span
                                      className={`w-4 h-4 rounded-full text-[9px] font-black flex items-center justify-center shrink-0 ${
                                        isCurrent
                                          ? 'bg-white/25 text-white'
                                          : 'bg-slate-100 text-slate-500 group-hover:bg-indigo-50 group-hover:text-indigo-600'
                                      }`}
                                    >
                                      {idx + 1}
                                    </span>
                                  )}
                                  <span className="truncate">{st.label}</span>
                                </button>
                              );
                            })}
                          </div>

                          {nextStep && (
                            <button
                              type="button"
                              disabled={busyId === order.id}
                              onClick={() => handleUpdateStatus(order.id, nextStep.key)}
                              className="sm:w-auto py-2 px-3 rounded-xl bg-slate-900 hover:bg-indigo-700 text-white text-[11px] font-black inline-flex items-center justify-center gap-1 transition shrink-0 shadow-xs active:scale-95 disabled:opacity-50"
                            >
                              <span>{nextStep.label}</span>
                              <ChevronRight size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Spacious Two-Group Action Footer */}
                    <div className="px-4 sm:px-5 py-3 bg-slate-50/90 border-t border-slate-100 flex flex-wrap items-center gap-2 justify-between">
                      {/* Utility Actions */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(order)}
                          className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 hover:text-indigo-700 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 transition shadow-2xs"
                        >
                          <Edit3 size={13} /> {isPaid ? 'Edit Kurir' : 'Ubah Ongkir'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPrintOrder(order)}
                          className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 hover:text-indigo-700 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 transition shadow-2xs"
                        >
                          <Printer size={13} /> Cetak Struk
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendWA(order)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-xs font-bold text-emerald-700 inline-flex items-center gap-1.5 transition"
                        >
                          <MessageCircle size={13} /> Kirim WA
                        </button>
                        {order.trackingCode && (
                          <button
                            type="button"
                            onClick={() => safeOpenExternalUrl(`/track/${order.trackingCode}`)}
                            className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 text-xs font-bold text-indigo-600 inline-flex items-center gap-1.5 transition shadow-2xs"
                          >
                            <ExternalLink size={13} /> Lacak
                          </button>
                        )}
                      </div>

                      {/* Payment Actions */}
                      {!isPaid ? (
                        <div className="flex items-center gap-2 ml-auto">
                          <button
                            type="button"
                            onClick={() => handleOpenQrisModal(order)}
                            className="px-3.5 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-xs font-black text-indigo-700 inline-flex items-center gap-1.5 transition"
                          >
                            <QrCode size={14} /> QRIS Dinamis
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSettleMethod('Cash');
                              setSettleMarkDelivered(true);
                              setSettleTarget({
                                orderIds: [order.id],
                                title: `Pelunasan Delivery #${order.orderNumber}`,
                                totalCollect: total,
                                externalFee: isExternal ? fee : 0,
                                netToCafe: netCafe
                              });
                            }}
                            className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black inline-flex items-center gap-1.5 transition shadow-sm shadow-emerald-600/20 active:scale-95"
                          >
                            <CheckCircle2 size={14} /> Lunasi
                          </button>
                        </div>
                      ) : (
                        <span className="ml-auto inline-flex items-center gap-1 text-xs font-bold text-emerald-700">
                          <CheckCircle2 size={14} /> Transaksi Lunas
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* RIGHT STICKY SIDEBAR: Rekap Setoran COD per Kurir + Pipeline Ringkas */}
        <div className="xl:col-span-4 2xl:col-span-3 xl:sticky xl:top-4 space-y-4">
          {/* Panel 1: Rekap Setoran COD per Kurir */}
          <div
            className={`rounded-2xl border shadow-xs overflow-hidden ${
              courierSettlements.length > 0
                ? 'bg-gradient-to-b from-amber-50/90 via-white to-white border-amber-200/90'
                : 'bg-white border-slate-200/80'
            }`}
          >
            <div
              className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${
                courierSettlements.length > 0
                  ? 'border-amber-200/70 bg-amber-50/70'
                  : 'border-slate-100 bg-slate-50/70'
              }`}
            >
              <h2 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                <Wallet size={14} className={courierSettlements.length > 0 ? 'text-amber-600' : 'text-emerald-600'} />
                Setoran COD per Kurir
              </h2>
              {courierSettlements.length > 0 ? (
                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-600 text-white">
                  {courierSettlements.length} Kurir
                </span>
              ) : (
                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                  Lunas
                </span>
              )}
            </div>

            <div className="p-3.5 space-y-3">
              {courierSettlements.length === 0 ? (
                <div className="py-6 text-center space-y-2">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200/80 text-emerald-600 flex items-center justify-center mx-auto">
                    <CheckCircle2 size={22} />
                  </div>
                  <div className="text-xs font-black text-slate-800">Semua Setoran COD Lunas</div>
                  <p className="text-[11px] text-slate-500 leading-relaxed px-2">
                    Belum ada tagihan COD yang belum disetorkan oleh kurir saat ini.
                  </p>
                </div>
              ) : (
                courierSettlements.map((cs: any, idx: number) => {
                  const netCafe = cs.courierType === 'EXTERNAL' ? cs.menuNetToCafe : cs.totalCollect;
                  const isSelected = selectedCourierName?.toLowerCase() === String(cs.courierName || '').toLowerCase();
                  return (
                    <div
                      key={idx}
                      className={`bg-white rounded-xl p-3.5 border shadow-2xs space-y-3 transition ${
                        isSelected
                          ? 'border-indigo-400 ring-2 ring-indigo-500/15'
                          : 'border-amber-200/80 hover:border-amber-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedCourierName(isSelected ? null : cs.courierName)}
                          className="flex items-center gap-2.5 text-left min-w-0 group"
                          title="Klik untuk filter pesanan kurir ini"
                        >
                          <div
                            className={`w-9 h-9 rounded-xl font-black text-xs flex items-center justify-center uppercase shrink-0 ${
                              cs.courierType === 'EXTERNAL'
                                ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                : 'bg-indigo-100 text-indigo-700 border border-indigo-200'
                            }`}
                          >
                            {getInitials(cs.courierName)}
                          </div>
                          <div className="min-w-0">
                            <div className="font-black text-sm text-slate-900 truncate group-hover:text-indigo-700">
                              {cs.courierName}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {cs.courierPhone || 'Klik untuk filter order'}
                            </div>
                          </div>
                        </button>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 ${
                            cs.courierType === 'EXTERNAL'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-indigo-100 text-indigo-800'
                          }`}
                        >
                          {cs.courierType === 'EXTERNAL' ? 'Eksternal' : 'Internal'} • {cs.orderCount}
                        </span>
                      </div>

                      <div className="bg-slate-50/90 rounded-xl p-2.5 text-xs space-y-1 border border-slate-100">
                        <div className="flex justify-between text-slate-600">
                          <span>Total Tagih Pelanggan</span>
                          <span className="font-bold text-slate-900">{fmt(cs.totalCollect)}</span>
                        </div>
                        {cs.internalDeliveryFee > 0 && (
                          <div className="flex justify-between text-indigo-700 text-[11px]">
                            <span>Termasuk Ongkir Internal</span>
                            <span className="font-bold">{fmt(cs.internalDeliveryFee)}</span>
                          </div>
                        )}
                        {cs.externalCourierFee > 0 && (
                          <div className="flex justify-between text-amber-700 text-[11px]">
                            <span>Potong Titipan Ongkir</span>
                            <span className="font-bold">-{fmt(cs.externalCourierFee)}</span>
                          </div>
                        )}
                        <div className="flex justify-between text-emerald-700 font-black pt-1.5 mt-1 border-t border-slate-200/80 text-xs">
                          <span>Wajib Setor ke Kasir</span>
                          <span className="text-sm">{fmt(netCafe)}</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setSettleMethod('Cash');
                          setSettleMarkDelivered(true);
                          setSettleTarget({
                            orderIds: cs.orderIds,
                            title: `Terima Setoran ${cs.courierName} (${cs.orderCount} Order COD)`,
                            totalCollect: cs.totalCollect,
                            externalFee: cs.externalCourierFee,
                            netToCafe: netCafe,
                            isBatch: true
                          });
                        }}
                        className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition shadow-sm shadow-emerald-600/20 active:scale-95 flex items-center justify-center gap-1.5"
                      >
                        <CheckCircle2 size={14} />
                        Terima Setoran ({fmt(netCafe)})
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Panel 2: Ringkasan Pipeline Pengantaran */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Truck size={14} className="text-indigo-600" /> Ringkasan Status Hari Ini
            </h3>
            <div className="space-y-1.5">
              {[
                { label: 'Menunggu Diproses', val: summary.pendingCount || 0, dot: 'bg-slate-400' },
                { label: 'Sedang Dimasak', val: summary.cookingCount || 0, dot: 'bg-amber-500' },
                { label: 'Siap Diantar Kurir', val: summary.readyCount || 0, dot: 'bg-sky-500' },
                { label: 'Dalam Perjalanan', val: summary.onDeliveryCount || 0, dot: 'bg-indigo-600' },
                { label: 'Selesai Diantar', val: summary.deliveredTodayCount || 0, dot: 'bg-emerald-500' }
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between text-xs py-1.5 px-2.5 rounded-xl bg-slate-50/80 border border-slate-100"
                >
                  <span className="flex items-center gap-2 text-slate-600 font-semibold">
                    <span className={`w-2 h-2 rounded-full ${row.dot}`} />
                    {row.label}
                  </span>
                  <span className="font-black text-slate-900">{row.val}</span>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1.5 leading-snug">
              <div className="flex items-start gap-1.5">
                <Info size={13} className="text-indigo-500 mt-0.5 shrink-0" />
                <span>
                  <strong className="text-slate-700">Kurir Internal:</strong> Ongkir masuk kas laci kafe namun tetap terpisah dari omzet menu.
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <Info size={13} className="text-amber-500 mt-0.5 shrink-0" />
                <span>
                  <strong className="text-slate-700">Kurir Eksternal:</strong> Ongkir dianggap titipan kurir &amp; tidak menambah saldo laci shift.
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Modal Edit Ongkir & Kurir */}
      {editTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleSaveEdit} className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-black text-slate-900 text-sm">Sesuaikan Pengantaran #{editTarget.orderNumber}</h3>
                <p className="text-[11px] text-slate-500">
                  {editTarget.status === 'Pending'
                    ? 'Ongkir yang diubah otomatis memperbarui total tagihan & QRIS.'
                    : 'Pesanan sudah lunas — hanya detail kurir/alamat yang dapat diperbarui.'}
                </p>
              </div>
              <button type="button" onClick={() => setEditTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X size={18} />
              </button>
            </div>

            {editTarget.status === 'Pending' && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">Nominal Ongkir Baru (Rp)</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.deliveryFee}
                  onChange={(e) => setEditForm((f) => ({ ...f, deliveryFee: Math.max(0, Number(e.target.value) || 0) }))}
                  className="w-full p-2.5 rounded-xl border border-indigo-200 font-black text-indigo-700 text-base outline-none focus:border-indigo-500"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5000, 10000, 15000, 20000].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setEditForm((f) => ({ ...f, deliveryFee: v }))}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        editForm.deliveryFee === v
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 hover:bg-indigo-50 text-slate-700'
                      }`}
                    >
                      {v === 0 ? 'Gratis' : `${v / 1000}rb`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700 block">Jenis Kurir</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setEditForm((f) => ({ ...f, courierType: 'INTERNAL' }))}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition ${
                    editForm.courierType === 'INTERNAL'
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  Kurir Internal (Masuk Kas)
                </button>
                <button
                  type="button"
                  onClick={() => setEditForm((f) => ({ ...f, courierType: 'EXTERNAL' }))}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition ${
                    editForm.courierType === 'EXTERNAL'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  Kurir Eksternal (Titipan)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Nama Kurir</label>
                <input
                  type="text"
                  value={editForm.courierName}
                  onChange={(e) => setEditForm((f) => ({ ...f, courierName: e.target.value }))}
                  className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-indigo-400"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">HP Kurir</label>
                <input
                  type="text"
                  value={editForm.courierPhone}
                  onChange={(e) => setEditForm((f) => ({ ...f, courierPhone: e.target.value }))}
                  className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-indigo-400"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Alamat Antar</label>
              <input
                type="text"
                value={editForm.deliveryAddress}
                onChange={(e) => setEditForm((f) => ({ ...f, deliveryAddress: e.target.value }))}
                className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-indigo-400"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Patokan / Catatan</label>
              <input
                type="text"
                value={editForm.deliveryNotes}
                onChange={(e) => setEditForm((f) => ({ ...f, deliveryNotes: e.target.value }))}
                className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-indigo-400"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition"
              >
                {savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Pelunasan COD / Terima Setoran */}
      {settleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-black text-slate-900 text-sm">{settleTarget.title}</h3>
              <button type="button" onClick={() => setSettleTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X size={18} />
              </button>
            </div>

            <div className="bg-slate-50 rounded-xl p-3.5 text-xs space-y-1.5 border border-slate-200/70">
              <div className="flex justify-between">
                <span className="text-slate-500">Total Tagihan Pelanggan</span>
                <span className="font-bold text-slate-900">{fmt(settleTarget.totalCollect)}</span>
              </div>
              {settleTarget.externalFee > 0 && (
                <div className="flex justify-between text-amber-700">
                  <span>Ongkir Titipan Kurir Eksternal</span>
                  <span className="font-bold">-{fmt(settleTarget.externalFee)}</span>
                </div>
              )}
              <div className="flex justify-between text-emerald-700 font-black text-sm pt-1.5 border-t border-slate-200">
                <span>Masuk Kas / Rekening Kafe</span>
                <span>{fmt(settleTarget.netToCafe)}</span>
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-2">Metode Pembayaran Aktual</label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { key: 'Cash', label: 'Tunai', icon: Banknote },
                  { key: 'QRIS', label: 'QRIS', icon: QrCode },
                  { key: 'Transfer', label: 'Transfer', icon: CreditCard }
                ].map((m) => {
                  const Icon = m.icon;
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setSettleMethod(m.key as any)}
                      className={`py-2.5 rounded-xl text-xs font-bold border flex flex-col items-center gap-1 transition ${
                        settleMethod === m.key
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Icon size={16} />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={settleMarkDelivered}
                onChange={(e) => setSettleMarkDelivered(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              Sekaligus tandai status pengantaran menjadi <strong>Selesai (DELIVERED)</strong>
            </label>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSettleTarget(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={settling}
                onClick={handleConfirmSettle}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition"
              >
                {settling ? 'Memproses...' : 'Konfirmasi Lunas'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal QRIS Dinamis Delivery */}
      {qrisModalOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 shadow-2xl text-center space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="font-black text-slate-900 text-sm">QRIS Dinamis #{qrisModalOrder.orderNumber}</span>
              <button type="button" onClick={() => setQrisModalOrder(null)} className="text-slate-400 hover:text-slate-700">
                <X size={18} />
              </button>
            </div>

            {qrisLoading ? (
              <div className="py-10 text-xs text-slate-400">Menghasilkan QRIS Dinamis...</div>
            ) : qrisPayload?.qrisDynamicString ? (
              <>
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 flex flex-col items-center">
                  <LocalQRCode value={qrisPayload.qrisDynamicString} size={240} className="w-52 h-52 object-contain" />
                  <div className="mt-2 text-lg font-black text-slate-900">{fmt(qrisPayload.amount)}</div>
                  {qrisPayload.deliveryFee > 0 && (
                    <div className="text-[11px] font-semibold text-indigo-600">
                      Sudah termasuk Ongkir {fmt(qrisPayload.deliveryFee)}
                    </div>
                  )}
                </div>

                {!qrisPayload.hasCustomQris && (
                  <div className="p-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 flex items-center gap-1.5 text-left">
                    <AlertCircle size={14} className="shrink-0" />
                    <span>QRIS Statis toko belum diatur (Pengaturan → Pembayaran).</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => downloadLocalQrPng(qrisPayload.qrisDynamicString, `QRIS-${qrisModalOrder.orderNumber}.png`, 480)}
                    className="py-2 px-3 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center justify-center gap-1"
                  >
                    <Download size={13} /> Unduh QRIS
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendWA(qrisModalOrder)}
                    className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
                  >
                    <MessageCircle size={13} /> Kirim WA
                  </button>
                </div>

                {qrisPayload.isMidtransEnabled && (
                  <button
                    type="button"
                    onClick={() => handleMidtransCharge(qrisModalOrder.id)}
                    className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black"
                  >
                    Bayar via Midtrans Snap QRIS
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const ord = qrisModalOrder;
                    setQrisModalOrder(null);
                    const fee = Math.max(0, Number(ord.deliveryFee || 0));
                    const isExt = String(ord.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL';
                    setSettleMethod('QRIS');
                    setSettleMarkDelivered(true);
                    setSettleTarget({
                      orderIds: [ord.id],
                      title: `Konfirmasi QRIS Lunas #${ord.orderNumber}`,
                      totalCollect: Number(ord.total || 0),
                      externalFee: isExt ? fee : 0,
                      netToCafe: isExt ? Math.max(0, Number(ord.total || 0) - fee) : Number(ord.total || 0)
                    });
                  }}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black"
                >
                  Konfirmasi Pembayaran QRIS Masuk
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* Thermal Receipt Printer */}
      {printOrder && (
        <ReceiptPrinter
          order={printOrder}
          storeSettings={posContext?.settings}
          forceBrowser={false}
          onClose={() => setPrintOrder(null)}
        />
      )}
    </div>
  );
};

export default CafeDeliveryView;
