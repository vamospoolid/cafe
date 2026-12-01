import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, Search, RefreshCw, Car, Wrench, Clock, CheckCircle2, AlertCircle,
  ArrowRight, Trash2, Sparkles, Eye, EyeOff, PackageCheck, User, PauseCircle, PlayCircle, RotateCcw, X
} from 'lucide-react';
import { usePOS } from '../../context/POSContext';
import { toast, confirmAlert } from '../../utils/alert';
import useSocket from '../../hooks/useSocket';

interface WorkOrderSummary {
  id: string;
  spkNumber: string;
  vehiclePlate: string;
  customerName: string;
  customerPhone?: string;
  complaint?: string;
  mechanicName?: string;
  status: 'PENDING' | 'ASSIGNED' | 'IN_PROGRESS' | 'WAITING_PARTS' | 'DONE' | 'PAID' | 'DELIVERED' | 'CANCELLED';
  totalAmount: number;
  paidAmount?: number;
  createdAt: string;
  services: Array<{
    id: string;
    serviceName: string;
    mechanicName?: string;
    mechanic?: { id: number; name: string };
  }>;
  parts: Array<{
    id: string;
    partName: string;
    qty: number;
    price?: number;
  }>;
}

const ALL_COLUMNS = [
  { key: 'PENDING', title: 'Antrean (Pending)', color: 'bg-amber-50 border-amber-200 text-amber-800', badge: 'bg-amber-500' },
  { key: 'IN_PROGRESS', title: 'Sedang Dikerjakan', color: 'bg-blue-50 border-blue-200 text-blue-800', badge: 'bg-blue-600' },
  { key: 'DONE', title: 'Selesai Servis', color: 'bg-emerald-50 border-emerald-200 text-emerald-800', badge: 'bg-emerald-600' },
  { key: 'PAID', title: 'Lunas / Selesai', color: 'bg-gray-100 border-gray-200 text-gray-700', badge: 'bg-gray-500' },
];

export const StatusBoard: React.FC = () => {
  const { token } = usePOS();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const socket = useSocket();

  const [workOrders, setWorkOrders] = useState<WorkOrderSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [clearing, setClearing] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [showPaidColumn, setShowPaidColumn] = useState<boolean>(true);
  const [statusFilter, setStatusFilter] = useState<string>(() => (searchParams.get('status') || 'ALL').toUpperCase());

  // Retur Sparepart Modal State
  const [returnModalWo, setReturnModalWo] = useState<WorkOrderSummary | null>(null);
  const [returnSelection, setReturnSelection] = useState<Record<string, { qty: number; condition: 'GOOD' | 'DAMAGED' }>>({});
  const [returnReason, setReturnReason] = useState<string>('Salah tipe / tidak jadi dipasang');
  const [returnRefundMethod, setReturnRefundMethod] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [submittingReturn, setSubmittingReturn] = useState<boolean>(false);

  useEffect(() => {
    const qStatus = (searchParams.get('status') || 'ALL').toUpperCase();
    setStatusFilter(qStatus);
  }, [searchParams]);

  const handleSelectStatusFilter = (nextStatus: string) => {
    setStatusFilter(nextStatus);
    if (nextStatus === 'ALL') {
      searchParams.delete('status');
    } else {
      searchParams.set('status', nextStatus);
    }
    setSearchParams(searchParams, { replace: true });
    if (nextStatus === 'PAID') setShowPaidColumn(true);
  };

  const openReturnModal = (wo: WorkOrderSummary) => {
    const initial: Record<string, { qty: number; condition: 'GOOD' | 'DAMAGED' }> = {};
    for (const p of wo.parts || []) {
      initial[p.id] = { qty: 0, condition: 'GOOD' };
    }
    setReturnSelection(initial);
    setReturnReason('Salah tipe / tidak jadi dipasang');
    setReturnRefundMethod('CASH');
    setReturnModalWo(wo);
  };

  const handleSubmitReturnParts = async (e: React.FormEvent) => {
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
        toast(data.message || 'Retur sparepart berhasil diproses & stok dikembalikan!', 'success');
        setReturnModalWo(null);
        fetchWorkOrders();
      } else {
        toast(data.error || 'Gagal memproses retur sparepart', 'error');
      }
    } catch {
      toast('Terjadi kesalahan jaringan saat memproses retur', 'error');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const fetchWorkOrders = useCallback(async () => {
    if (!token) return;
    try {
      setLoading(true);
      const res = await fetch('/api/bengkel/work-orders?boardOnly=true', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setWorkOrders(data);
      } else {
        toast('Gagal memuat data SPK', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Koneksi terputus saat mengambil data SPK', 'error');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchWorkOrders();
  }, [fetchWorkOrders]);

  // Real-time listener via Socket.IO
  useEffect(() => {
    if (!socket) return;

    const handleUpdate = () => {
      fetchWorkOrders();
    };

    socket.on('spk:created', handleUpdate);
    socket.on('spk:status_updated', handleUpdate);

    return () => {
      socket.off('spk:created', handleUpdate);
      socket.off('spk:status_updated', handleUpdate);
    };
  }, [socket, fetchWorkOrders]);

  const handleUpdateStatus = async (id: string, newStatus: string) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/bengkel/work-orders/${id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ status: newStatus })
      });

      if (res.ok) {
        toast(`Status SPK berhasil diubah ke ${newStatus}`, 'success');
        fetchWorkOrders();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal mengubah status SPK', 'error');
      }
    } catch (err) {
      console.error(err);
      toast('Terjadi kesalahan saat memperbarui status', 'error');
    }
  };

  // Bersihkan semua transaksi berstatus LUNAS (PAID -> DELIVERED)
  const handleClearPaid = async () => {
    if (!token || clearing) return;
    const confirmed = await confirmAlert(
      'Bersihkan Kolom Lunas?',
      'Semua SPK berstatus LUNAS di papan ini akan ditandai sebagai DELIVERED (unit diambil) dan diarsipkan dari papan kerja.',
      'Ya, Bersihkan'
    );
    if (!confirmed.isConfirmed) return;
    setClearing(true);
    try {
      const res = await fetch('/api/bengkel/work-orders/clear-paid', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        }
      });

      if (res.ok) {
        const data = await res.json();
        toast(`🧹 ${data.message || `${data.count || 0} SPK lunas berhasil dibersihkan!`}`, 'success');
        fetchWorkOrders();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal membersihkan SPK lunas', 'error');
      }
    } catch {
      toast('Terjadi kesalahan jaringan', 'error');
    } finally {
      setClearing(false);
    }
  };

  const filteredOrders = workOrders.filter(wo => {
    if (statusFilter && statusFilter !== 'ALL') {
      if (statusFilter === 'IN_PROGRESS') {
        if (wo.status !== 'IN_PROGRESS' && wo.status !== 'ASSIGNED') return false;
      } else if (wo.status !== statusFilter) {
        return false;
      }
    }
    if (!search) return true;
    const q = search.toLowerCase();
    const custName = (wo.customerName || (wo as any).customer?.name || '').toLowerCase();
    const plate = (wo.vehiclePlate || (wo as any).vehicle?.plateNumber || '').toLowerCase();
    return (
      wo.spkNumber.toLowerCase().includes(q) ||
      plate.includes(q) ||
      custName.includes(q)
    );
  });

  const waitingPartsCount = workOrders.filter(wo => wo.status === 'WAITING_PARTS').length;

  const paidOrders = filteredOrders.filter(wo => wo.status === 'PAID');
  const activeColumns = showPaidColumn ? ALL_COLUMNS : ALL_COLUMNS.filter(c => c.key !== 'PAID');

  return (
    <div className="p-4 sm:p-6 bg-slate-50 min-h-screen">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">Status Board SPK Bengkel</h1>
            <span className="px-2.5 py-0.5 text-xs font-black rounded-full bg-purple-100 text-purple-700">
              Live Real-Time
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Pantau alur pengerjaan servis kendaraan pit bengkel, mekanik yang bertugas, dan status antrean.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Tombol Bersihkan yang Lunas */}
          {paidOrders.length > 0 && (
            <button
              onClick={handleClearPaid}
              disabled={clearing}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-black rounded-xl shadow-2xs transition active:scale-95 cursor-pointer disabled:opacity-50"
              title="Bersihkan semua transaksi yang sudah lunas dari papan kerja"
            >
              <Trash2 size={15} className="text-rose-600" />
              <span>{clearing ? 'Membersihkan...' : `Bersihkan yang Lunas (${paidOrders.length})`}</span>
            </button>
          )}

          {/* Toggle Sembunyikan/Tampilkan Kolom Lunas */}
          <button
            onClick={() => setShowPaidColumn(!showPaidColumn)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border transition shadow-2xs cursor-pointer ${showPaidColumn
              ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              : 'bg-purple-50 border-purple-300 text-purple-800'
              }`}
            title="Sembunyikan atau tampilkan kolom transaksi lunas"
          >
            {showPaidColumn ? <EyeOff size={15} /> : <Eye size={15} />}
            <span className="hidden sm:inline">
              {showPaidColumn ? 'Fokus 4 Kolom Antrean' : 'Tampilkan Kolom Lunas'}
            </span>
          </button>

          <button
            onClick={() => fetchWorkOrders()}
            className="p-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition shadow-2xs cursor-pointer"
            title="Segarkan data"
          >
            <RefreshCw size={17} className={loading ? 'animate-spin' : ''} />
          </button>

          <button
            onClick={() => navigate('/bengkel/spk/new')}
            className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-800 hover:to-indigo-800 text-white text-xs font-bold rounded-xl shadow-md transition active:scale-95 cursor-pointer"
          >
            <Plus size={16} />
            <span>Buat SPK Baru</span>
          </button>
        </div>
      </div>

      {/* Search Bar & Quick Status Filter Pills */}
      <div className="mb-5 flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari Plat Nomor, Nomor SPK, atau Nama Pelanggan..."
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500 shadow-2xs"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
          {[
            { key: 'ALL', label: 'Semua Status' },
            { key: 'PENDING', label: 'Antrean' },
            { key: 'IN_PROGRESS', label: 'Dikerjakan' },
            { key: 'WAITING_PARTS', label: `Tunggu Part${waitingPartsCount > 0 ? ` (${waitingPartsCount})` : ''}` },
            { key: 'DONE', label: 'Selesai Servis' },
            { key: 'PAID', label: 'Lunas' }
          ].map(pill => {
            const active = statusFilter === pill.key;
            const isWait = pill.key === 'WAITING_PARTS';
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => handleSelectStatusFilter(pill.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition cursor-pointer ${active
                  ? isWait
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'bg-purple-700 text-white shadow-sm'
                  : isWait && waitingPartsCount > 0
                    ? 'bg-orange-50 text-orange-800 border border-orange-200 hover:bg-orange-100'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Kanban Board Columns */}
      <div className={`grid grid-cols-1 md:grid-cols-2 ${showPaidColumn ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4`}>
        {activeColumns.map(col => {
          const items = filteredOrders.filter(wo => {
            if (col.key === 'IN_PROGRESS') {
              return wo.status === 'IN_PROGRESS' || wo.status === 'ASSIGNED' || wo.status === 'WAITING_PARTS';
            }
            return wo.status === col.key;
          });

          return (
            <div key={col.key} className="flex flex-col bg-slate-100/70 rounded-2xl p-3 border border-slate-200 min-h-[500px]">
              {/* Column Header */}
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
                <span className="font-extrabold text-xs sm:text-sm text-slate-800">{col.title}</span>
                <div className="flex items-center gap-1.5">
                  {col.key === 'PAID' && items.length > 0 && (
                    <button
                      onClick={handleClearPaid}
                      disabled={clearing}
                      className="text-[10px] font-bold text-rose-600 hover:text-rose-800 bg-white hover:bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-lg shadow-2xs transition cursor-pointer"
                      title="Bersihkan semua transaksi lunas"
                    >
                      Bersihkan
                    </button>
                  )}
                  <span className={`text-[11px] px-2 py-0.5 rounded-full text-white font-black ${col.badge}`}>
                    {items.length}
                  </span>
                </div>
              </div>

              {/* Cards List */}
              <div className="flex-1 space-y-3 overflow-y-auto max-h-[calc(100vh-270px)] pr-1 scrollbar-thin">
                {items.length === 0 ? (
                  <div className="h-32 flex flex-col items-center justify-center text-slate-400 text-xs border border-dashed border-slate-300 rounded-xl">
                    <span>Tidak ada SPK</span>
                  </div>
                ) : (
                  items.map(wo => (
                    <div
                      key={wo.id}
                      onClick={() => navigate(`/bengkel/spk/${wo.id}`)}
                      className="bg-white rounded-xl p-3.5 border border-slate-200 shadow-2xs hover:shadow-md transition cursor-pointer hover:border-purple-300 group"
                    >
                      {/* SPK Header */}
                      <div className="flex items-center justify-between gap-1.5 mb-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-black text-purple-700 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-100">
                            {wo.spkNumber}
                          </span>
                          {wo.status === 'WAITING_PARTS' && (
                            <span className="text-[10px] font-black text-orange-800 bg-orange-100 px-2 py-0.5 rounded-full border border-orange-200">
                              Tunggu Part
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400 font-mono shrink-0">
                          {new Date(wo.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>

                      {/* Plat Nomor & Customer */}
                      <div className="flex items-center gap-2 mb-1.5">
                        <Car size={16} className="text-purple-600 shrink-0" />
                        <span className="font-black text-slate-900 text-sm tracking-wide">
                          {wo.vehiclePlate || (wo as any).vehicle?.plateNumber || 'UMUM'}
                        </span>
                      </div>

                      <div className="text-xs text-slate-600 mb-2 truncate">
                        Pelanggan: <span className="font-semibold text-slate-800">{wo.customerName || (wo as any).customer?.name || 'Walk-In'}</span>
                      </div>

                      {/* Assigned Mechanic Badge */}
                      {(() => {
                        const mechNames = Array.from(
                          new Set(
                            [
                              wo.mechanicName,
                              ...(wo.services || []).map(s => s.mechanicName || s.mechanic?.name)
                            ].filter(Boolean) as string[]
                          )
                        );
                        if (mechNames.length === 0) return null;
                        return (
                          <div className="flex items-center gap-1.5 text-[11px] text-indigo-700 bg-indigo-50/80 border border-indigo-100 px-2 py-1 rounded-lg mb-2">
                            <User size={12} className="shrink-0" />
                            <span className="truncate font-bold">Mekanik: {mechNames.join(', ')}</span>
                          </div>
                        );
                      })()}

                      {/* Complaint Preview */}
                      {wo.complaint && (
                        <div className="text-[11px] text-slate-500 bg-slate-50 p-2 rounded-lg mb-2 line-clamp-2 italic border border-slate-100">
                          "{wo.complaint}"
                        </div>
                      )}

                      {/* Services & Parts Summary */}
                      {wo.services.length > 0 && (
                        <div className="flex items-center gap-1.5 text-xs text-slate-600 mb-2">
                          <Wrench size={13} className="text-purple-600 shrink-0" />
                          <span className="truncate font-medium">
                            {wo.services.map(s => s.serviceName).join(', ')}
                          </span>
                        </div>
                      )}

                      {/* Bottom Footer & Actions */}
                      <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-slate-100 text-xs flex-wrap">
                        <span className="font-black text-purple-950">
                          Rp {wo.totalAmount.toLocaleString('id-ID')}
                        </span>

                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {wo.status === 'PENDING' && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleUpdateStatus(wo.id, 'IN_PROGRESS');
                              }}
                              className="flex items-center gap-1 text-blue-600 hover:text-blue-800 font-bold bg-blue-50 hover:bg-blue-100 px-2 py-1 rounded-lg transition cursor-pointer"
                            >
                              <span>Kerjakan</span>
                              <ArrowRight size={13} />
                            </button>
                          )}

                          {(wo.status === 'ASSIGNED' || wo.status === 'IN_PROGRESS') && (
                            <>
                              {wo.status === 'ASSIGNED' && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUpdateStatus(wo.id, 'IN_PROGRESS');
                                  }}
                                  className="flex items-center gap-1 text-blue-600 hover:text-blue-800 font-bold bg-blue-50 hover:bg-blue-100 px-2 py-1 rounded-lg transition cursor-pointer"
                                >
                                  <span>Mulai</span>
                                  <ArrowRight size={13} />
                                </button>
                              )}
                              {wo.status === 'IN_PROGRESS' && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleUpdateStatus(wo.id, 'WAITING_PARTS');
                                  }}
                                  className="flex items-center gap-1 text-orange-700 hover:text-orange-900 font-bold bg-orange-50 hover:bg-orange-100 border border-orange-200 px-2 py-1 rounded-lg transition cursor-pointer"
                                  title="Tandai menunggu sparepart"
                                >
                                  <PauseCircle size={12} />
                                  <span>Tunggu Part</span>
                                </button>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUpdateStatus(wo.id, 'DONE');
                                }}
                                className="flex items-center gap-1 text-emerald-600 hover:text-emerald-800 font-bold bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-lg transition cursor-pointer"
                              >
                                <span>Selesai</span>
                                <CheckCircle2 size={13} />
                              </button>
                            </>
                          )}

                          {wo.status === 'WAITING_PARTS' && (
                            <>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUpdateStatus(wo.id, 'IN_PROGRESS');
                                }}
                                className="flex items-center gap-1 text-blue-700 hover:text-blue-900 font-bold bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-1 rounded-lg transition cursor-pointer"
                                title="Sparepart tersedia, lanjutkan pengerjaan"
                              >
                                <PlayCircle size={12} />
                                <span>Lanjut</span>
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUpdateStatus(wo.id, 'DONE');
                                }}
                                className="flex items-center gap-1 text-emerald-600 hover:text-emerald-800 font-bold bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-lg transition cursor-pointer"
                              >
                                <span>Selesai</span>
                                <CheckCircle2 size={13} />
                              </button>
                            </>
                          )}

                          {wo.status === 'DONE' && (
                            <>
                              {wo.parts?.length > 0 && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openReturnModal(wo);
                                  }}
                                  className="flex items-center gap-1 text-amber-700 hover:text-amber-900 font-bold bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-1 rounded-lg transition cursor-pointer"
                                  title="Retur sparepart dari SPK ini"
                                >
                                  <RotateCcw size={12} />
                                  <span>Retur</span>
                                </button>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(`/bengkel/spk/${wo.id}`);
                                }}
                                className="flex items-center gap-1 text-purple-700 hover:text-purple-900 font-black bg-purple-100 hover:bg-purple-200 px-2.5 py-1 rounded-lg transition shadow-2xs cursor-pointer"
                              >
                                <span>Bayar Kasir</span>
                                <ArrowRight size={13} />
                              </button>
                            </>
                          )}

                          {wo.status === 'PAID' && (
                            <>
                              {wo.parts?.length > 0 && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openReturnModal(wo);
                                  }}
                                  className="flex items-center gap-1 text-amber-700 hover:text-amber-900 font-bold bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-1 rounded-lg transition cursor-pointer"
                                  title="Retur sebagian/seluruh sparepart & kembalikan stok"
                                >
                                  <RotateCcw size={12} />
                                  <span>Retur Part</span>
                                </button>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUpdateStatus(wo.id, 'DELIVERED');
                                }}
                                className="flex items-center gap-1 text-emerald-700 hover:text-emerald-900 font-bold bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-1 rounded-lg transition cursor-pointer"
                                title="Tandai kendaraan sudah diambil oleh konsumen"
                              >
                                <PackageCheck size={13} className="text-emerald-600" />
                                <span>Ambil Unit</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Modal Retur Suku Cadang (Partial Return + Auto Restock + Refund Cashflow) */}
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
                  {returnModalWo.spkNumber} • {returnModalWo.vehiclePlate} ({returnModalWo.customerName})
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

            <form onSubmit={handleSubmitReturnParts} className="p-4 sm:p-5 space-y-4">
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {returnModalWo.parts.map((part) => {
                  const cfg = returnSelection[part.id] || { qty: 0, condition: 'GOOD' as const };
                  return (
                    <div key={part.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-xs text-slate-900 truncate">{part.partName}</div>
                          <div className="text-[11px] text-slate-500">
                            Qty di SPK: <strong>{part.qty}</strong>
                            {part.price ? ` • Rp ${Number(part.price).toLocaleString('id-ID')}/pcs` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({
                              ...prev,
                              [part.id]: { ...cfg, qty: Math.max(0, cfg.qty - 1) }
                            }))}
                            className="w-7 h-7 rounded-lg bg-white border border-slate-300 font-black text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            -
                          </button>
                          <span className="w-7 text-center font-mono font-black text-xs text-slate-900">{cfg.qty}</span>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({
                              ...prev,
                              [part.id]: { ...cfg, qty: Math.min(part.qty, cfg.qty + 1) }
                            }))}
                            className="w-7 h-7 rounded-lg bg-white border border-slate-300 font-black text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {cfg.qty > 0 && (
                        <div className="flex items-center gap-2 pt-1.5 border-t border-slate-200 text-[11px]">
                          <span className="font-semibold text-slate-600">Kondisi:</span>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, condition: 'GOOD' } }))}
                            className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${cfg.condition === 'GOOD' ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                          >
                            Layak Jual (+Stok)
                          </button>
                          <button
                            type="button"
                            onClick={() => setReturnSelection(prev => ({ ...prev, [part.id]: { ...cfg, condition: 'DAMAGED' } }))}
                            className={`px-2 py-0.5 rounded-md font-bold cursor-pointer ${cfg.condition === 'DAMAGED' ? 'bg-rose-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                          >
                            Rusak (Tanpa Restok)
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {(returnModalWo.status === 'PAID' || (returnModalWo.paidAmount || 0) > 0) && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">Metode Refund Pengembalian Dana</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setReturnRefundMethod('CASH')}
                      className={`py-2 px-3 rounded-xl text-xs font-bold border transition cursor-pointer ${returnRefundMethod === 'CASH' ? 'bg-purple-700 text-white border-purple-700' : 'bg-white text-slate-600 border-slate-200'}`}
                    >
                      Tunai (Laci Kasir)
                    </button>
                    <button
                      type="button"
                      onClick={() => setReturnRefundMethod('TRANSFER')}
                      className={`py-2 px-3 rounded-xl text-xs font-bold border transition cursor-pointer ${returnRefundMethod === 'TRANSFER' ? 'bg-purple-700 text-white border-purple-700' : 'bg-white text-slate-600 border-slate-200'}`}
                    >
                      Transfer Bank
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Alasan Retur</label>
                <input
                  type="text"
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="Contoh: Part salah tipe / batal dipasang"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:bg-white focus:border-purple-500 outline-none"
                />
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={submittingReturn}
                  onClick={() => setReturnModalWo(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submittingReturn}
                  className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  {submittingReturn ? 'Memproses Retur...' : 'Konfirmasi Retur Part'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default StatusBoard;
