import React, { useState, useEffect, useContext, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  History, Search, RotateCcw, Printer, Filter, Wrench, DollarSign, BarChart2,
  Car, Download, Calendar, Eye, Package, X, RefreshCw
} from 'lucide-react';
import { POSContext } from '../../context/POSContext';
import { exportJsonRowsToXlsx } from '../../utils/safeWorkbook';
import { getTodayStr, getYesterdayStr, getLast7DaysRange, getThisMonthRange } from '../../utils/dateUtils';
import { toast } from '../../utils/alert';
import { WorkOrderReceiptPrinter } from './WorkOrderReceiptPrinter';

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Antrean', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  ASSIGNED: { label: 'Ditugaskan', cls: 'bg-sky-100 text-sky-800 border-sky-200' },
  IN_PROGRESS: { label: 'Dikerjakan', cls: 'bg-blue-100 text-blue-800 border-blue-200' },
  WAITING_PARTS: { label: 'Tunggu Part', cls: 'bg-orange-100 text-orange-800 border-orange-200' },
  DONE: { label: 'Selesai Servis', cls: 'bg-indigo-100 text-indigo-800 border-indigo-200' },
  PAID: { label: 'Lunas', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  DELIVERED: { label: 'Lunas / Diambil', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  CANCELLED: { label: 'Dibatalkan', cls: 'bg-rose-100 text-rose-800 border-rose-200' }
};

export const BengkelTransactionHistoryView: React.FC = () => {
  const posContext = useContext(POSContext);
  const token = posContext?.token;
  const navigate = useNavigate();

  const [workOrders, setWorkOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isFilterOpen, setIsFilterOpen] = useState<boolean>(true);

  const [preset, setPreset] = useState<'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'all'>('today');
  const [startDate, setStartDate] = useState<string>(getTodayStr());
  const [endDate, setEndDate] = useState<string>(getTodayStr());
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Reprint Thermal state
  const [printWorkOrder, setPrintWorkOrder] = useState<any | null>(null);

  // Partial Part Return Modal
  const [returnModalWo, setReturnModalWo] = useState<any | null>(null);
  const [returnSelection, setReturnSelection] = useState<Record<string, { qty: number; condition: 'GOOD' | 'DAMAGED' }>>({});
  const [returnReason, setReturnReason] = useState<string>('Salah tipe / tidak jadi dipasang');
  const [returnRefundMethod, setReturnRefundMethod] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [submittingReturn, setSubmittingReturn] = useState<boolean>(false);

  const formatCurrency = (val: number) => `Rp ${(Number(val) || 0).toLocaleString('id-ID')}`;
  const formatDate = (isoString: string) => {
    if (!isoString) return '-';
    const d = new Date(isoString);
    return `${d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })} ${d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`;
  };

  const handleSelectPreset = (next: 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'all') => {
    setPreset(next);
    if (next === 'today') {
      const t = getTodayStr();
      setStartDate(t);
      setEndDate(t);
    } else if (next === 'yesterday') {
      const y = getYesterdayStr();
      setStartDate(y);
      setEndDate(y);
    } else if (next === 'week') {
      const r = getLast7DaysRange();
      setStartDate(r.startDate);
      setEndDate(r.endDate);
    } else if (next === 'month') {
      const r = getThisMonthRange();
      setStartDate(r.startDate);
      setEndDate(r.endDate);
    } else if (next === 'all') {
      setStartDate('');
      setEndDate('');
    }
  };

  const fetchWorkOrders = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (startDate && endDate) {
        params.append('startDate', startDate);
        params.append('endDate', endDate);
      }
      if (statusFilter && statusFilter !== 'ALL') {
        params.append('status', statusFilter);
      }
      params.append('tzOffset', String(new Date().getTimezoneOffset()));
      params.append('limit', '200');

      const res = await fetch(`/api/bengkel/work-orders?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setWorkOrders(Array.isArray(data) ? data : []);
      } else {
        toast('Gagal memuat riwayat transaksi SPK bengkel', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Terjadi kesalahan koneksi saat memuat riwayat SPK', 'error');
    } finally {
      setLoading(false);
    }
  }, [token, startDate, endDate, statusFilter]);

  useEffect(() => {
    fetchWorkOrders();
  }, [fetchWorkOrders]);

  const filteredOrders = workOrders.filter((wo) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      String(wo.spkNumber || '').toLowerCase().includes(q) ||
      String(wo.vehiclePlate || '').toLowerCase().includes(q) ||
      String(wo.customerName || wo.customer?.name || '').toLowerCase().includes(q) ||
      String(wo.customerPhone || wo.customer?.phone || '').toLowerCase().includes(q)
    );
  });

  const validOrders = filteredOrders.filter((wo) => wo.status !== 'CANCELLED');
  const paidOrders = validOrders.filter((wo) => wo.status === 'PAID' || wo.status === 'DELIVERED');
  const totalSales = paidOrders.reduce((sum, wo) => sum + Number(wo.totalAmount || 0), 0);
  const avgSales = paidOrders.length > 0 ? Math.round(totalSales / paidOrders.length) : 0;

  const handleExportExcel = () => {
    void exportJsonRowsToXlsx(
      'Riwayat SPK Bengkel',
      filteredOrders.map((wo) => ({
        'No. SPK': wo.spkNumber,
        Tanggal: formatDate(wo.createdAt),
        'Plat Nomor': wo.vehiclePlate || '-',
        Kendaraan: [wo.vehicleBrand, wo.vehicleModel].filter(Boolean).join(' ') || wo.vehicleType || '-',
        Pelanggan: wo.customerName || wo.customer?.name || 'Walk-In',
        'Rincian Jasa': (wo.services || []).map((s: any) => s.serviceName).join(', ') || '-',
        'Rincian Sparepart': (wo.parts || []).map((p: any) => `${p.partName} (${p.qty}x)`).join(', ') || '-',
        'Total Jasa': Number(wo.totalServices || 0),
        'Total Sparepart': Number(wo.totalParts || 0),
        Diskon: Number(wo.discount || 0),
        'Total Tagihan': Number(wo.totalAmount || 0),
        'Metode Bayar': wo.paymentMethod || '-',
        Status: wo.status
      })),
      `Riwayat_SPK_Bengkel_${Date.now()}.xlsx`
    );
  };

  const openReturnModal = (wo: any) => {
    const initial: Record<string, { qty: number; condition: 'GOOD' | 'DAMAGED' }> = {};
    for (const p of wo.parts || []) {
      initial[p.id] = { qty: 0, condition: 'GOOD' };
    }
    setReturnSelection(initial);
    setReturnReason('Salah tipe / tidak jadi dipasang');
    setReturnRefundMethod('CASH');
    setReturnModalWo(wo);
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !returnModalWo || submittingReturn) return;
    const selectedParts = Object.entries(returnSelection)
      .filter(([, cfg]) => cfg.qty > 0)
      .map(([partId, cfg]) => ({ partId, qty: cfg.qty, condition: cfg.condition }));

    if (selectedParts.length === 0) {
      toast('Pilih minimal 1 sparepart dengan jumlah retur >= 1', 'warning');
      return;
    }

    setSubmittingReturn(true);
    try {
      const res = await fetch(`/api/bengkel/work-orders/${returnModalWo.id}/return-parts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          parts: selectedParts,
          reason: returnReason.trim() || 'Retur Suku Cadang Konsumen',
          refundMethod: returnRefundMethod
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast(data.message || 'Retur suku cadang berhasil diproses!', 'success');
        setReturnModalWo(null);
        fetchWorkOrders();
      } else {
        toast(data.error || 'Gagal memproses retur suku cadang', 'error');
      }
    } catch {
      toast('Terjadi kesalahan koneksi saat memproses retur', 'error');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const handleReset = () => {
    handleSelectPreset('today');
    setStatusFilter('ALL');
    setSearchQuery('');
  };

  return (
    <div className="p-2.5 sm:p-6 pb-36 sm:pb-16 w-full flex flex-col gap-3 sm:gap-4 bg-slate-50 min-h-screen">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-lg sm:text-2xl font-black flex items-center gap-2 text-slate-900">
            <History className="text-purple-700" size={24} />
            Riwayat Transaksi &amp; SPK Bengkel
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Rekap nota servis, penjualan sparepart, cetak ulang struk thermal, dan retur suku cadang
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchWorkOrders}
            className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>Segarkan</span>
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Download size={14} />
            <span>Export Excel</span>
          </button>
        </div>
      </div>

      {/* 3 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
        <div className="flex items-center justify-between p-3 sm:p-4 border-l-4 border-purple-600 shadow-xs bg-white rounded-xl sm:rounded-2xl">
          <div className="min-w-0">
            <div className="text-base sm:text-2xl font-black text-slate-900 truncate">{validOrders.length} SPK</div>
            <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">
              Total SPK Aktif/Lunas ({paidOrders.length} Lunas)
            </div>
          </div>
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-purple-50 text-purple-700 flex items-center justify-center shrink-0">
            <Wrench size={18} />
          </div>
        </div>

        <div className="flex items-center justify-between p-3 sm:p-4 border-l-4 border-emerald-500 shadow-xs bg-white rounded-xl sm:rounded-2xl">
          <div className="min-w-0">
            <div className="text-base sm:text-2xl font-black text-emerald-600 truncate">{formatCurrency(totalSales)}</div>
            <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">Total Omzet SPK Lunas</div>
          </div>
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <DollarSign size={18} />
          </div>
        </div>

        <div className="col-span-2 sm:col-span-1 flex items-center justify-between p-3 sm:p-4 border-l-4 border-indigo-500 shadow-xs bg-white rounded-xl sm:rounded-2xl">
          <div className="min-w-0">
            <div className="text-base sm:text-2xl font-black text-indigo-700 truncate">{formatCurrency(avgSales)}</div>
            <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">Rata-rata Nilai per SPK</div>
          </div>
          <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <BarChart2 size={18} />
          </div>
        </div>
      </div>

      {/* Filter Card & Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="border-b border-slate-200">
          <button
            type="button"
            onClick={() => setIsFilterOpen(!isFilterOpen)}
            className="w-full p-3 sm:p-3.5 flex justify-between items-center bg-slate-50/70 hover:bg-slate-100/70 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 font-bold text-xs sm:text-sm text-purple-800">
              <Filter size={14} /> Filter &amp; Pencarian SPK Bengkel
            </div>
            <span className={`text-xs text-slate-400 transition-transform ${isFilterOpen ? 'rotate-180' : ''}`}>▼</span>
          </button>

          {isFilterOpen && (
            <div className="p-3 sm:p-4 space-y-3 border-t border-slate-100">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <span className="text-[11px] font-bold text-slate-400 whitespace-nowrap mr-1 flex items-center gap-1">
                  <Calendar size={12} /> Periode:
                </span>
                {([
                  { id: 'today', label: 'Hari Ini' },
                  { id: 'yesterday', label: 'Kemarin' },
                  { id: 'week', label: '7 Hari' },
                  { id: 'month', label: 'Bulan Ini' },
                  { id: 'all', label: 'Semua' },
                  { id: 'custom', label: 'Kustom' }
                ] as const).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectPreset(p.id)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition ${
                      preset === p.id ? 'bg-purple-700 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                {preset === 'custom' ? (
                  <>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-0.5">Dari Tanggal</label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-0.5">Sampai Tanggal</label>
                      <input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold"
                      />
                    </div>
                  </>
                ) : (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 mb-0.5">Tanggal Spesifik</label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => {
                        setPreset('custom');
                        setStartDate(e.target.value);
                        setEndDate(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-0.5">Status SPK</label>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
                  >
                    <option value="ALL">Semua Status</option>
                    <option value="PAID">Lunas / Diambil</option>
                    <option value="PENDING">Aktif / Belum Lunas</option>
                    <option value="CANCELLED">Dibatalkan</option>
                  </select>
                </div>

                <div className={preset === 'custom' ? 'col-span-2 md:col-span-1' : 'col-span-2'}>
                  <label className="block text-[11px] font-bold text-slate-500 mb-0.5">Cari Plat / No. SPK / Pelanggan</label>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <Search size={14} className="absolute left-2.5 top-2 text-slate-400" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="DD 1234 XY / SPK-2026... / Nama"
                        className="w-full pl-8 pr-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <RotateCcw size={13} /> Reset
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* List / Table */}
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-400">Memuat riwayat transaksi SPK bengkel...</div>
        ) : filteredOrders.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            Belum ada transaksi SPK bengkel pada periode/filter ini.
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredOrders.map((wo) => {
                const st = STATUS_BADGES[wo.status] || { label: wo.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                return (
                  <div key={wo.id} className="p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-black text-xs text-purple-800 bg-purple-50 px-2 py-0.5 rounded border border-purple-100">
                        {wo.spkNumber}
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-black text-sm text-slate-900 flex items-center gap-1.5">
                          <Car size={14} className="text-purple-600" />
                          <span>{wo.vehiclePlate || 'UMUM'}</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {wo.customerName || wo.customer?.name || 'Walk-In'} • {formatDate(wo.createdAt)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-black text-sm text-slate-900">{formatCurrency(wo.totalAmount)}</div>
                        <div className="text-[10px] text-slate-400 uppercase font-bold">{wo.paymentMethod || '-'}</div>
                      </div>
                    </div>

                    {((wo.services?.length || 0) > 0 || (wo.parts?.length || 0) > 0) && (
                      <div className="text-[11px] text-slate-600 bg-slate-50 rounded-lg p-2 space-y-0.5">
                        {wo.services?.length > 0 && (
                          <div className="truncate">
                            <strong>Jasa:</strong> {wo.services.map((s: any) => s.serviceName).join(', ')}
                          </div>
                        )}
                        {wo.parts?.length > 0 && (
                          <div className="truncate">
                            <strong>Part:</strong> {wo.parts.map((p: any) => `${p.partName} (${p.qty}x)`).join(', ')}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => navigate(`/bengkel/spk/${wo.id}`)}
                        className="px-2.5 py-1.5 rounded-lg bg-purple-50 text-purple-700 font-bold text-[11px] flex items-center gap-1 border border-purple-200 cursor-pointer"
                      >
                        <Eye size={12} /> Detail
                      </button>
                      <button
                        type="button"
                        onClick={() => setPrintWorkOrder(wo)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        <Printer size={12} /> Cetak
                      </button>
                      {wo.parts?.length > 0 && wo.status !== 'CANCELLED' && (
                        <button
                          type="button"
                          onClick={() => openReturnModal(wo)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-800 font-bold text-[11px] flex items-center gap-1 border border-amber-200 cursor-pointer"
                        >
                          <RotateCcw size={12} /> Retur
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase font-bold border-b border-slate-200">
                  <tr>
                    <th className="p-3.5">No. SPK &amp; Tanggal</th>
                    <th className="p-3.5">Kendaraan &amp; Pelanggan</th>
                    <th className="p-3.5">Rincian Jasa &amp; Sparepart</th>
                    <th className="p-3.5 text-right">Total</th>
                    <th className="p-3.5 text-center">Bayar</th>
                    <th className="p-3.5 text-center">Status</th>
                    <th className="p-3.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrders.map((wo) => {
                    const st = STATUS_BADGES[wo.status] || { label: wo.status, cls: 'bg-slate-100 text-slate-700 border-slate-200' };
                    return (
                      <tr key={wo.id} className="hover:bg-slate-50/80 transition">
                        <td className="p-3.5 whitespace-nowrap">
                          <div className="font-mono font-black text-purple-800">{wo.spkNumber}</div>
                          <div className="text-[11px] text-slate-400">{formatDate(wo.createdAt)}</div>
                        </td>
                        <td className="p-3.5">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                              {wo.vehiclePlate || 'UMUM'}
                            </span>
                            <span className="text-slate-500 text-[11px] truncate max-w-[140px]">
                              {[wo.vehicleBrand, wo.vehicleModel].filter(Boolean).join(' ')}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            {wo.customerName || wo.customer?.name || 'Walk-In'}
                          </div>
                        </td>
                        <td className="p-3.5 max-w-xs">
                          {wo.services?.length > 0 && (
                            <div className="text-slate-700 truncate flex items-center gap-1">
                              <Wrench size={11} className="text-purple-600 shrink-0" />
                              <span className="truncate">{wo.services.map((s: any) => s.serviceName).join(', ')}</span>
                            </div>
                          )}
                          {wo.parts?.length > 0 && (
                            <div className="text-slate-500 text-[11px] truncate flex items-center gap-1 mt-0.5">
                              <Package size={11} className="text-amber-600 shrink-0" />
                              <span className="truncate">{wo.parts.map((p: any) => `${p.partName} (${p.qty}x)`).join(', ')}</span>
                            </div>
                          )}
                        </td>
                        <td className="p-3.5 text-right whitespace-nowrap">
                          <div className="font-black text-slate-900">{formatCurrency(wo.totalAmount)}</div>
                          {Number(wo.discount || 0) > 0 && (
                            <div className="text-[10px] text-rose-600">Diskon -{formatCurrency(wo.discount)}</div>
                          )}
                        </td>
                        <td className="p-3.5 text-center whitespace-nowrap">
                          <span className="text-[11px] font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                            {wo.paymentMethod || '-'}
                          </span>
                        </td>
                        <td className="p-3.5 text-center whitespace-nowrap">
                          <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                        </td>
                        <td className="p-3.5 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => navigate(`/bengkel/spk/${wo.id}`)}
                              className="p-1.5 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-700 cursor-pointer"
                              title="Lihat / Edit SPK"
                            >
                              <Eye size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setPrintWorkOrder(wo)}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                              title="Cetak Ulang Struk Thermal"
                            >
                              <Printer size={14} />
                            </button>
                            {wo.parts?.length > 0 && wo.status !== 'CANCELLED' && (
                              <button
                                type="button"
                                onClick={() => openReturnModal(wo)}
                                className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                                title="Retur Suku Cadang"
                              >
                                <RotateCcw size={12} /> Retur
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Reprint Thermal Modal */}
      {printWorkOrder && (
        <WorkOrderReceiptPrinter
          workOrder={printWorkOrder}
          onClose={() => setPrintWorkOrder(null)}
        />
      )}

      {/* Retur Sparepart Modal */}
      {returnModalWo && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => !submittingReturn && setReturnModalWo(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 bg-amber-50 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <RotateCcw size={17} className="text-amber-700" />
                  Retur Sparepart SPK
                </h3>
                <p className="text-xs text-slate-600 font-mono mt-0.5">
                  {returnModalWo.spkNumber} • {returnModalWo.vehiclePlate}
                </p>
              </div>
              <button
                type="button"
                disabled={submittingReturn}
                onClick={() => setReturnModalWo(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmitReturn} className="p-4 sm:p-5 space-y-4">
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {(returnModalWo.parts || []).map((part: any) => {
                  const cfg = returnSelection[part.id] || { qty: 0, condition: 'GOOD' as const };
                  return (
                    <div key={part.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-xs text-slate-900 truncate">{part.partName}</div>
                          <div className="text-[11px] text-slate-500">
                            Qty: <strong>{part.qty}</strong> • {formatCurrency(part.price)}/pcs
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, qty: Math.max(0, cfg.qty - 1) } }))}
                            className="w-7 h-7 rounded-lg bg-white border border-slate-300 font-black text-slate-700 cursor-pointer"
                          >-</button>
                          <span className="w-7 text-center font-mono font-black text-xs">{cfg.qty}</span>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, qty: Math.min(part.qty, cfg.qty + 1) } }))}
                            className="w-7 h-7 rounded-lg bg-white border border-slate-300 font-black text-slate-700 cursor-pointer"
                          >+</button>
                        </div>
                      </div>
                      {cfg.qty > 0 && (
                        <div className="flex items-center gap-2 pt-1.5 border-t border-slate-200 text-[11px]">
                          <span className="font-semibold text-slate-600">Kondisi:</span>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, condition: 'GOOD' } }))}
                            className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${cfg.condition === 'GOOD' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                          >Layak Jual (+Stok)</button>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, condition: 'DAMAGED' } }))}
                            className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${cfg.condition === 'DAMAGED' ? 'bg-rose-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                          >Rusak (Tanpa Restok)</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {(returnModalWo.status === 'PAID' || returnModalWo.status === 'DELIVERED' || (returnModalWo.paidAmount || 0) > 0) && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">Metode Refund Pengembalian Dana</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setReturnRefundMethod('CASH')}
                      className={`py-2 px-3 rounded-xl text-xs font-bold border cursor-pointer ${returnRefundMethod === 'CASH' ? 'bg-purple-700 text-white border-purple-700' : 'bg-white text-slate-600 border-slate-200'}`}
                    >Tunai (Laci Kasir)</button>
                    <button
                      type="button"
                      onClick={() => setReturnRefundMethod('TRANSFER')}
                      className={`py-2 px-3 rounded-xl text-xs font-bold border cursor-pointer ${returnRefundMethod === 'TRANSFER' ? 'bg-purple-700 text-white border-purple-700' : 'bg-white text-slate-600 border-slate-200'}`}
                    >Transfer Bank</button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Alasan Retur</label>
                <input
                  type="text"
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                />
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={submittingReturn}
                  onClick={() => setReturnModalWo(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs cursor-pointer"
                >Batal</button>
                <button
                  type="submit"
                  disabled={submittingReturn}
                  className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs disabled:opacity-50 cursor-pointer"
                >{submittingReturn ? 'Memproses...' : 'Konfirmasi Retur Part'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default BengkelTransactionHistoryView;
