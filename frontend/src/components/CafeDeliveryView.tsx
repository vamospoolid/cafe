import React, { useState, useEffect, useContext, useCallback } from 'react';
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
  Package
} from 'lucide-react';
import { POSContext } from '../context/POSContext';
import useSocket from '../hooks/useSocket';
import { toast } from '../utils/alert';
import { safeOpenExternalUrl } from '../utils/htmlSanitizer';
import { generateWhatsAppReceiptUrl } from '../utils/receiptFormatter';
import ReceiptPrinter from './ReceiptPrinter';
import LocalQRCode, { downloadLocalQrPng } from './LocalQRCode';

const DELIVERY_STEPS = [
  { key: 'PENDING', label: 'Menunggu' },
  { key: 'COOKING', label: 'Dimasak' },
  { key: 'READY', label: 'Siap Antar' },
  { key: 'ON_DELIVERY', label: 'Diantar' },
  { key: 'DELIVERED', label: 'Selesai' }
];

const fmt = (val: number) => `Rp ${Math.round(Number(val) || 0).toLocaleString('id-ID')}`;

const CafeDeliveryView: React.FC = () => {
  const posContext = useContext(POSContext);
  const socket = useSocket();

  const [orders, setOrders] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({
    activeCount: 0,
    onDeliveryCount: 0,
    codUnpaidCount: 0,
    codUnpaidTotal: 0,
    qrisPendingCount: 0,
    qrisPendingTotal: 0,
    internalDeliveryFeeToday: 0,
    externalDeliveryFeeToday: 0,
    courierSettlements: []
  });
  const [filter, setFilter] = useState<'active' | 'cod_unpaid' | 'delivered' | 'all'>('active');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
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

  const fetchQueue = useCallback(async () => {
    if (!posContext?.token) return;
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

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-black text-slate-900 flex items-center gap-2.5">
            <span className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-200">
              <Bike size={20} />
            </span>
            Antrean Delivery &amp; Setoran COD
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Kelola status pengantaran kurir, sesuaikan ongkir sebelum lunas, cetak struk COD/QRIS, dan rekonsiliasi setoran kurir.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchQueue}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 text-xs font-bold text-slate-700 shadow-xs transition self-start sm:self-auto"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Muat Ulang
        </button>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500">
            <span>Delivery Aktif</span>
            <Truck size={16} className="text-indigo-500" />
          </div>
          <div className="text-2xl font-black text-slate-900 mt-1">{summary.activeCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            Sedang diantar: <strong className="text-indigo-600">{summary.onDeliveryCount}</strong>
          </div>
        </div>

        <div className="bg-amber-50/70 rounded-2xl p-4 border border-amber-200/80 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-amber-800">
            <span>COD / QRIS Belum Lunas</span>
            <Wallet size={16} className="text-amber-600" />
          </div>
          <div className="text-xl md:text-2xl font-black text-amber-950 mt-1">
            {fmt((summary.codUnpaidTotal || 0) + (summary.qrisPendingTotal || 0))}
          </div>
          <div className="text-[11px] text-amber-700 mt-0.5">
            {summary.codUnpaidCount} COD • {summary.qrisPendingCount} Menunggu QRIS
          </div>
        </div>

        <div className="bg-emerald-50/60 rounded-2xl p-4 border border-emerald-200/80 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-emerald-800">
            <span>Ongkir Internal (Kas Kafe)</span>
            <Banknote size={16} className="text-emerald-600" />
          </div>
          <div className="text-xl md:text-2xl font-black text-emerald-950 mt-1">
            {fmt(summary.internalDeliveryFeeToday)}
          </div>
          <div className="text-[11px] text-emerald-700 mt-0.5">Terpisah dari omzet menu hari ini</div>
        </div>

        <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold text-slate-600">
            <span>Ongkir Eksternal (Titipan)</span>
            <Package size={16} className="text-slate-500" />
          </div>
          <div className="text-xl md:text-2xl font-black text-slate-900 mt-1">
            {fmt(summary.externalDeliveryFeeToday)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Hak kurir / ojol, tidak masuk kas laci</div>
        </div>
      </div>

      {/* Courier COD Settlement Strip */}
      {Array.isArray(summary.courierSettlements) && summary.courierSettlements.length > 0 && (
        <div className="bg-gradient-to-r from-amber-50 via-orange-50/70 to-white rounded-2xl p-4 border border-amber-200 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-black uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
              <Wallet size={14} className="text-amber-600" /> Rekap Setoran COD per Kurir
            </h2>
            <span className="text-[11px] font-bold text-amber-700">
              {summary.courierSettlements.length} Kurir Belum Setor
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {summary.courierSettlements.map((cs: any, idx: number) => {
              const netCafe = cs.courierType === 'EXTERNAL' ? cs.menuNetToCafe : cs.totalCollect;
              return (
                <div key={idx} className="bg-white rounded-xl p-3 border border-amber-200/80 shadow-2xs flex flex-col justify-between gap-2">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-sm text-slate-900 truncate">{cs.courierName}</span>
                      <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                        cs.courierType === 'EXTERNAL'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-indigo-100 text-indigo-800'
                      }`}>
                        {cs.courierType === 'EXTERNAL' ? 'Eksternal' : 'Internal'} • {cs.orderCount} Order
                      </span>
                    </div>
                    <div className="mt-2 text-xs space-y-0.5 text-slate-600">
                      <div className="flex justify-between">
                        <span>Total Tagih Pelanggan:</span>
                        <span className="font-bold text-slate-900">{fmt(cs.totalCollect)}</span>
                      </div>
                      {cs.externalCourierFee > 0 && (
                        <div className="flex justify-between text-amber-700">
                          <span>Titipan Ongkir Kurir:</span>
                          <span className="font-bold">-{fmt(cs.externalCourierFee)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-emerald-700 font-black pt-1 border-t border-slate-100">
                        <span>Wajib Setor ke Kasir:</span>
                        <span>{fmt(netCafe)}</span>
                      </div>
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
                    className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-xs"
                  >
                    Terima Setoran ({fmt(netCafe)})
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
        <div className="flex gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {[
            { key: 'active', label: `Aktif (${summary.activeCount})` },
            { key: 'cod_unpaid', label: `Belum Lunas (${(summary.codUnpaidCount || 0) + (summary.qrisPendingCount || 0)})` },
            { key: 'delivered', label: `Selesai (${summary.deliveredTodayCount})` },
            { key: 'all', label: 'Semua Hari Ini' }
          ].map(tab => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key as any)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition border ${
                filter === tab.key
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari no. nota, pelanggan, alamat, kurir..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white border border-slate-200 text-xs outline-none focus:border-indigo-400"
          />
        </div>
      </div>

      {/* Delivery Orders List */}
      {loading ? (
        <div className="bg-white rounded-2xl p-12 text-center border border-slate-200 text-slate-400 text-sm">
          Memuat antrean pengantaran...
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl p-12 text-center border border-slate-200 space-y-2">
          <Bike size={40} className="mx-auto text-slate-300" />
          <div className="font-bold text-slate-700 text-sm">Belum ada pesanan Delivery di kategori ini</div>
          <p className="text-xs text-slate-400">
            Pilih mode <strong>Delivery</strong> di Kasir POS untuk mencatat pengantaran, ongkir, COD, dan QRIS.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {orders.map((order) => {
            const isPaid = order.status === 'Paid';
            const ds = String(order.deliveryStatus || 'PENDING').toUpperCase();
            const stepIndex = DELIVERY_STEPS.findIndex(s => s.key === ds);
            const fee = Math.max(0, Number(order.deliveryFee || 0));
            const isExternal = String(order.courierType || 'INTERNAL').toUpperCase() === 'EXTERNAL';
            const netCafe = isExternal ? Math.max(0, Number(order.total || 0) - fee) : Number(order.total || 0);

            return (
              <div
                key={order.id}
                className={`bg-white rounded-2xl border shadow-xs overflow-hidden flex flex-col justify-between ${
                  !isPaid ? 'border-amber-200 ring-1 ring-amber-100' : 'border-slate-200'
                }`}
              >
                <div className="p-4 space-y-3">
                  {/* Top Row */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-black text-sm text-slate-900">#{order.orderNumber}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                          isPaid
                            ? 'bg-emerald-100 text-emerald-800'
                            : order.paymentMethod === 'QRIS_PENDING'
                            ? 'bg-indigo-100 text-indigo-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}>
                          {isPaid
                            ? `LUNAS (${order.paymentMethod || 'Tunai'})`
                            : order.paymentMethod === 'QRIS_PENDING'
                            ? 'MENUNGGU QRIS'
                            : 'BELUM LUNAS • COD'}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-slate-700 mt-1">
                        {order.customerName || 'Pelanggan'}
                        {order.customerPhone && <span className="text-slate-400 font-normal"> • {order.customerPhone}</span>}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-base font-black text-slate-900">{fmt(order.total)}</div>
                      <div className="text-[11px] font-semibold text-indigo-600">
                        Ongkir: {fee > 0 ? fmt(fee) : 'Gratis'} ({isExternal ? 'Titipan' : 'Internal'})
                      </div>
                    </div>
                  </div>

                  {/* Address & Courier */}
                  <div className="bg-slate-50 rounded-xl p-2.5 text-xs space-y-1 border border-slate-100">
                    <div className="flex items-start gap-1.5 text-slate-700">
                      <MapPin size={13} className="text-indigo-500 mt-0.5 shrink-0" />
                      <div>
                        <span className="font-semibold">{order.deliveryAddress || 'Alamat belum diisi'}</span>
                        {order.deliveryNotes && (
                          <div className="text-[11px] text-slate-500 italic">Patokan: {order.deliveryNotes}</div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-600 pt-1 border-t border-slate-200/60">
                      <span className="flex items-center gap-1">
                        <Bike size={12} className="text-slate-400" />
                        Kurir: <strong>{order.courierName || 'Belum ditugaskan'}</strong>
                        {order.courierPhone && ` (${order.courierPhone})`}
                      </span>
                      <span className="flex items-center gap-1 text-slate-400">
                        <Clock size={11} />
                        {new Date(order.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  </div>

                  {/* Items Preview */}
                  <div className="text-xs text-slate-600 space-y-0.5 max-h-20 overflow-y-auto">
                    {(order.items || []).map((it: any, idx: number) => (
                      <div key={idx} className="flex justify-between">
                        <span className="truncate pr-2">
                          <strong className="text-slate-800">{it.qty}x</strong> {it.product?.name || 'Item'}
                          {it.notes && <span className="text-slate-400 italic"> ({it.notes})</span>}
                        </span>
                        <span className="font-semibold text-slate-700 shrink-0">{fmt(it.subtotal || it.price * it.qty)}</span>
                      </div>
                    ))}
                  </div>

                  {/* Delivery Status Stepper */}
                  <div className="grid grid-cols-5 gap-1 pt-1">
                    {DELIVERY_STEPS.map((st, idx) => {
                      const isDone = idx <= stepIndex;
                      const isCurrent = st.key === ds;
                      return (
                        <button
                          key={st.key}
                          type="button"
                          disabled={busyId === order.id}
                          onClick={() => handleUpdateStatus(order.id, st.key)}
                          className={`py-1.5 px-1 rounded-lg text-[10px] font-bold transition border text-center truncate ${
                            isCurrent
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                              : isDone
                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              : 'bg-white text-slate-400 border-slate-200 hover:border-indigo-300 hover:text-slate-700'
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Action Footer */}
                <div className="px-4 py-3 bg-slate-50/90 border-t border-slate-100 flex flex-wrap items-center gap-1.5 justify-between">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(order)}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] font-bold text-slate-700 flex items-center gap-1 transition"
                    >
                      <Edit3 size={12} /> {isPaid ? 'Kurir' : 'Ubah Ongkir'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintOrder(order)}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] font-bold text-slate-700 flex items-center gap-1 transition"
                    >
                      <Printer size={12} /> Struk
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendWA(order)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-bold text-emerald-700 flex items-center gap-1 transition"
                    >
                      <MessageCircle size={12} /> WA
                    </button>
                    {order.trackingCode && (
                      <button
                        type="button"
                        onClick={() => safeOpenExternalUrl(`/track/${order.trackingCode}`)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] font-bold text-indigo-600 flex items-center gap-1 transition"
                      >
                        <ExternalLink size={12} /> Lacak
                      </button>
                    )}
                  </div>

                  {!isPaid && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenQrisModal(order)}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-[11px] font-bold text-indigo-700 flex items-center gap-1 transition"
                      >
                        <QrCode size={12} /> QRIS
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSettleMethod('Cash');
                          setSettleMarkDelivered(true);
                          setSettleTarget({
                            orderIds: [order.id],
                            title: `Pelunasan Delivery #${order.orderNumber}`,
                            totalCollect: Number(order.total || 0),
                            externalFee: isExternal ? fee : 0,
                            netToCafe: netCafe
                          });
                        }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black flex items-center gap-1 transition shadow-xs"
                      >
                        <CheckCircle2 size={12} /> Lunasi
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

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
                  onChange={(e) => setEditForm(f => ({ ...f, deliveryFee: Math.max(0, Number(e.target.value) || 0) }))}
                  className="w-full p-2.5 rounded-xl border border-indigo-200 font-black text-indigo-700 text-base outline-none focus:border-indigo-500"
                />
                <div className="flex gap-1.5">
                  {[0, 5000, 10000, 15000, 20000].map(v => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setEditForm(f => ({ ...f, deliveryFee: v }))}
                      className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-[11px] font-bold text-slate-700"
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
                  onClick={() => setEditForm(f => ({ ...f, courierType: 'INTERNAL' }))}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border ${
                    editForm.courierType === 'INTERNAL'
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  Kurir Internal (Masuk Kas)
                </button>
                <button
                  type="button"
                  onClick={() => setEditForm(f => ({ ...f, courierType: 'EXTERNAL' }))}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border ${
                    editForm.courierType === 'EXTERNAL'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'bg-white text-slate-600 border-slate-200'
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
                  onChange={(e) => setEditForm(f => ({ ...f, courierName: e.target.value }))}
                  className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">HP Kurir</label>
                <input
                  type="text"
                  value={editForm.courierPhone}
                  onChange={(e) => setEditForm(f => ({ ...f, courierPhone: e.target.value }))}
                  className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Alamat Antar</label>
              <input
                type="text"
                value={editForm.deliveryAddress}
                onChange={(e) => setEditForm(f => ({ ...f, deliveryAddress: e.target.value }))}
                className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Patokan / Catatan</label>
              <input
                type="text"
                value={editForm.deliveryNotes}
                onChange={(e) => setEditForm(f => ({ ...f, deliveryNotes: e.target.value }))}
                className="w-full p-2 rounded-xl border border-slate-200 text-xs outline-none"
              />
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black"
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
                ].map(m => {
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
                className="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={settling}
                onClick={handleConfirmSettle}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm"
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
