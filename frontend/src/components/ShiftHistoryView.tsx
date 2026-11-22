import React, { useState, useEffect, useContext } from 'react';
import { History, Clock, FileText, CheckCircle, Play, Square, Download, RefreshCw, AlertCircle, Timer, AlertTriangle, X, ShieldAlert, Save, EyeOff, Banknote } from 'lucide-react';
import OpenShiftModal from './OpenShiftModal';
import { POSContext } from '../context/POSContext';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { exportShiftSettlementPDF, exportFinancialPDF } from '../utils/pdfGenerator';
import { toast } from '../utils/alert';

const ShiftHistoryView = () => {
  const [shifts, setShifts] = useState<any[]>([]);
  const [activeShift, setActiveShift] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'open' | 'close'>('open');

  // Denomination Breakdown Modal State (Owner Audit)
  const [isDenomModalOpen, setIsDenomModalOpen] = useState(false);
  const [selectedDenomShift, setSelectedDenomShift] = useState<any | null>(null);

  // Force Close State (Admin only)
  const [isForceCloseModalOpen, setIsForceCloseModalOpen] = useState(false);
  const [selectedShiftToForceClose, setSelectedShiftToForceClose] = useState<any | null>(null);
  const [forceCloseSummary, setForceCloseSummary] = useState<any | null>(null);
  const [forceCloseForm, setForceCloseForm] = useState({
    saldoFisikLaci: '',
    catatan: ''
  });
  const [savingForceClose, setSavingForceClose] = useState(false);
  const [runningShiftAutoCutoff, setRunningShiftAutoCutoff] = useState(false);

  const posContext = useContext(POSContext);

  const formatCurrency = (val: number) => `Rp ${Number(val || 0).toLocaleString('id-ID')}`;
  const formatTime = (iso: string) => {
    if (!iso) return '-';
    return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar' });
  };
  const formatDate = (iso: string) => {
    if (!iso) return '-';
    return new Date(iso).toLocaleDateString('id-ID', { timeZone: 'Asia/Makassar' });
  };

  const fetchShifts = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/shifts', {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setShifts(data);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const fetchActiveShift = async () => {
    try {
      const res = await fetch('/api/shifts/current', {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setActiveShift(data);
      } else {
        setActiveShift(null);
      }
    } catch (e) {
      console.error(e);
      setActiveShift(null);
    }
  };

  const fetchData = () => {
    fetchShifts();
    fetchActiveShift();
  };

  useEffect(() => {
    fetchShifts();
    fetchActiveShift();
  }, [posContext?.token]);

  const handleOpenShift = () => {
    setModalMode('open');
    setIsModalOpen(true);
  };

  const handleCloseShift = () => {
    setModalMode('close');
    setIsModalOpen(true);
  };

  const handleOpenDenomModal = (shift: any) => {
    setSelectedDenomShift(shift);
    setIsDenomModalOpen(true);
  };

  const handleOpenForceCloseModal = async (shift: any) => {
    setSelectedShiftToForceClose(shift);
    setSavingForceClose(false);
    try {
      // Fetch pre-reconciliation summary
      const res = await fetch('/api/shifts/current-summary', {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setForceCloseSummary(data);
        setForceCloseForm({
          saldoFisikLaci: String(data.expectedCash || shift.saldoAwal || 0),
          catatan: 'Tutup Shift Paksa oleh Admin / Supervisor (Kasir Berhalangan)'
        });
      } else {
        setForceCloseSummary({ expectedCash: shift.saldoAwal });
        setForceCloseForm({
          saldoFisikLaci: String(shift.saldoAwal || 0),
          catatan: 'Tutup Shift Paksa oleh Admin / Supervisor (Kasir Berhalangan)'
        });
      }
    } catch (e) {
      setForceCloseSummary({ expectedCash: shift.saldoAwal });
      setForceCloseForm({
        saldoFisikLaci: String(shift.saldoAwal || 0),
        catatan: 'Tutup Shift Paksa oleh Admin / Supervisor (Kasir Berhalangan)'
      });
    }
    setIsForceCloseModalOpen(true);
  };

  const handleSaveForceClose = async () => {
    if (!selectedShiftToForceClose) return;
    setSavingForceClose(true);
    try {
      const res = await fetch(`/api/shifts/${selectedShiftToForceClose.id}/force-close`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({
          saldoFisikLaci: Number(forceCloseForm.saldoFisikLaci) || 0,
          catatan: forceCloseForm.catatan
        })
      });

      if (res.ok) {
        toast(`Shift #${selectedShiftToForceClose.id} berhasil ditutup paksa!`, 'success');
        setIsForceCloseModalOpen(false);
        setSelectedShiftToForceClose(null);
        fetchData();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menutup shift paksa', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Terjadi kesalahan saat menutup shift paksa', 'error');
    } finally {
      setSavingForceClose(false);
    }
  };

  const handleRunShiftAutoCutoff = async () => {
    setRunningShiftAutoCutoff(true);
    try {
      const res = await fetch('/api/shifts/auto-cutoff', {
        method: 'POST',
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      const data = await res.json();
      if (res.ok) {
        toast(data.message || 'Auto Cut-off shift gantung selesai!', 'success');
        fetchData();
      } else {
        toast(data.error || 'Gagal menjalankan auto cut-off shift', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Terjadi kesalahan saat auto cut-off shift', 'error');
    } finally {
      setRunningShiftAutoCutoff(false);
    }
  };

  const handleDownloadShiftSlip = async (shift: any) => {
    try {
      await exportShiftSettlementPDF(
        posContext?.settings || {},
        shift,
        shift.user?.name || 'Kasir'
      );
      toast(`Slip Berita Acara Shift #${shift.id} berhasil diunduh!`, 'success');
    } catch (e) {
      console.error(e);
      toast('Gagal mengunduh Slip Shift', 'error');
    }
  };

  const exportPDF = async () => {
    if (shifts.length === 0) {
      toast('Tidak ada riwayat shift untuk dicetak.', 'error');
      return;
    }
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      const firstShiftDate = shifts[shifts.length - 1]?.waktuBuka ? shifts[shifts.length - 1].waktuBuka.split('T')[0] : todayStr;
      await exportFinancialPDF(
        'shifts',
        posContext?.settings || { storeName: 'MUKI RAMEN' },
        shifts,
        firstShiftDate,
        todayStr,
        posContext?.user?.username || 'Supervisor'
      );
      toast('Laporan Rekapitulasi Shift berhasil diunduh!', 'success');
    } catch (e) {
      console.error(e);
      toast('Gagal mencetak laporan shift', 'error');
    }
  };

  return (
    <div className="p-3 sm:p-6 pb-52 sm:pb-16 w-full flex flex-col gap-3.5 sm:gap-4">
      {/* HEADER / ACTION TOOLBAR */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-2.5 sm:gap-4 shrink-0">
        <div className="hidden sm:block">
          <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 text-slate-900">
            <History className="text-primary" size={24} /> Riwayat &amp; Rekap Shift Kasir
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">Kelola pembukaan dan penutupan shift kasir setiap harinya</p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap">
          <button
            onClick={handleRunShiftAutoCutoff}
            disabled={runningShiftAutoCutoff}
            className="flex-1 sm:flex-initial px-3.5 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold shadow-sm flex items-center justify-center gap-1.5 rounded-xl transition-all"
            title="Tutup otomatis shift kasir kemarin yang masih menggantung"
          >
            <Timer size={14} className="text-amber-600" />
            {runningShiftAutoCutoff ? 'Memproses...' : 'Auto Cut-off EOD'}
          </button>
          <button
            className="flex-1 sm:flex-initial btn bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 py-2.5 px-3.5 text-xs font-bold shadow-sm flex items-center justify-center gap-1.5 rounded-xl transition-all"
            onClick={fetchData}
            title="Refresh data shift"
          >
            <RefreshCw size={14} className="text-slate-400" /> Refresh
          </button>
          <button
            className="flex-1 sm:flex-initial btn bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 py-2.5 px-3.5 text-xs font-bold shadow-sm flex items-center justify-center gap-1.5 rounded-xl transition-all"
            onClick={exportPDF}
          >
            <FileText size={15} className="text-rose-500" /> Export PDF
          </button>
        </div>
      </div>

      {/* ── STATUS SHIFT BANNER ─────────────────────────────────────────────── */}
      {activeShift ? (
        <div className="bg-gradient-to-r from-indigo-600 to-indigo-700 border border-indigo-500/50 p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row justify-between sm:items-center gap-4 shadow-lg shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center shrink-0">
              <Timer size={20} className="text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-white font-black text-sm">Shift Aktif Sedang Berjalan</span>
                <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              </div>
              <p className="text-indigo-200 text-xs mt-0.5">
                Dibuka sejak <strong className="text-white">{new Date(activeShift.waktuBuka).toLocaleString('id-ID', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}</strong>
                {' '}• Kasir: <strong className="text-white">{activeShift.user?.name || 'Admin'}</strong>
                {' '}• Modal Awal: <strong className="text-white">{formatCurrency(activeShift.saldoAwal)}</strong>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => handleOpenForceCloseModal(activeShift)}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-xs shadow active:scale-95 transition-all flex items-center gap-1.5"
              title="Tutup paksa oleh Admin/Supervisor"
            >
              <ShieldAlert size={14} /> Force Close (Admin)
            </button>
            <button
              onClick={handleCloseShift}
              className="px-5 py-2.5 rounded-xl bg-white text-indigo-700 font-black text-xs shadow hover:bg-indigo-50 active:scale-95 transition-all flex items-center gap-2"
            >
              <Square size={14} /> Tutup Shift & Rekap
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl flex flex-col sm:flex-row justify-between sm:items-center gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
              <AlertCircle size={18} className="text-amber-600" />
            </div>
            <div>
              <div className="font-extrabold text-amber-900 text-sm">Tidak Ada Shift Aktif</div>
              <p className="text-amber-700 text-xs mt-0.5">Buka shift terlebih dahulu sebelum kasir mulai menerima transaksi.</p>
            </div>
          </div>
          <button
            onClick={handleOpenShift}
            className="self-start sm:self-center shrink-0 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-md active:scale-95 transition-all flex items-center gap-2"
          >
            <Play size={14} /> Buka Shift Sekarang
          </button>
        </div>
      )}

      <div className="card flex-1 flex flex-col p-0 overflow-hidden shadow-sm bg-white rounded-2xl border border-slate-200/80 shrink-0">
        {loading ? (
          <div className="p-12 text-center text-slate-400 font-medium text-xs">Memuat riwayat shift...</div>
        ) : shifts.length === 0 ? (
          <div className="p-12 text-center text-slate-400 font-medium text-xs">Tidak ada riwayat shift ditemukan.</div>
        ) : (
          <>
            {/* Mobile Cards View (< 640px) */}
            <div className="sm:hidden divide-y divide-slate-100">
              {shifts.map((shift) => (
                <div key={shift.id} className="p-4 space-y-3 bg-white">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-extrabold text-sm text-slate-900">{shift.user?.name || 'Kasir'}</div>
                      <div className="text-[11px] text-slate-500 font-medium flex items-center gap-1 mt-0.5">
                        <Clock size={12} className="text-slate-400" /> {formatDate(shift.waktuBuka)} ({formatTime(shift.waktuBuka)} - {shift.waktuTutup ? formatTime(shift.waktuTutup) : 'Aktif'})
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      {shift.status === 'Closed' ? (
                        <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold flex items-center gap-1">
                          <CheckCircle size={11} /> Selesai
                        </span>
                      ) : (
                        <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-bold flex items-center gap-1">
                          <Play size={11} /> Aktif
                        </span>
                      )}
                      {shift.isBlindCount && shift.status === 'Closed' && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-slate-800 text-amber-300 font-black flex items-center gap-0.5">
                          <EyeOff size={9} /> Blind ✓
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold">Saldo Awal:</span>
                      <span className="font-medium text-slate-700">{formatCurrency(shift.saldoAwal)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold">Sistem (Ekspektasi):</span>
                      <span className="font-bold text-slate-900">{shift.saldoSistem !== null ? formatCurrency(shift.saldoSistem) : '-'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold">Fisik Laci:</span>
                      <span className="font-bold text-primary">{shift.saldoFisikLaci !== null ? formatCurrency(shift.saldoFisikLaci) : '-'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block font-bold">Selisih Kas:</span>
                      {shift.selisih !== null ? (
                        <span className={`font-bold px-1.5 py-0.2 rounded text-[11px] ${
                          shift.selisih === 0 ? 'bg-slate-100 text-slate-600' :
                          shift.selisih > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                        }`}>
                          {shift.selisih > 0 ? '+' : ''}{formatCurrency(shift.selisih)}
                        </span>
                      ) : '-'}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                    {shift.status === 'Open' && (
                      <button
                        className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-xl text-xs font-bold transition-all border border-amber-200 flex items-center gap-1.5"
                        onClick={() => handleOpenForceCloseModal(shift)}
                      >
                        <ShieldAlert size={13} /> Force Close
                      </button>
                    )}
                    {shift.status === 'Closed' && shift.cashDenominations && (
                      <button
                        className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-xl text-xs font-bold transition-all border border-indigo-200 flex items-center gap-1.5"
                        onClick={() => handleOpenDenomModal(shift)}
                      >
                        <Banknote size={13} /> Pecahan
                      </button>
                    )}
                    <button
                      className="px-3 py-1.5 bg-slate-100 hover:bg-indigo-50 hover:text-indigo-600 text-slate-700 rounded-xl text-xs font-bold transition-all border border-slate-200 flex items-center gap-1.5"
                      onClick={() => handleDownloadShiftSlip(shift)}
                    >
                      <Download size={13} /> Unduh Slip PDF
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= 640px) */}
            <div className="hidden sm:block table-responsive p-0 overflow-x-auto">
              <table className="data-table w-full text-left border-collapse">
                <thead>
                  <tr>
                    <th>TANGGAL &amp; WAKTU</th>
                    <th>KASIR</th>
                    <th>SALDO AWAL</th>
                    <th>SALDO SISTEM</th>
                    <th>SALDO FISIK</th>
                    <th>SELISIH</th>
                    <th>STATUS</th>
                    <th className="text-right">AKSI</th>
                  </tr>
                </thead>
                <tbody>
                  {shifts.map((shift) => (
                    <tr key={shift.id}>
                      <td>
                        <div className="font-bold text-gray-800">{formatDate(shift.waktuBuka)}</div>
                        <div className="text-xs text-muted flex items-center gap-1">
                          <Clock size={12} /> {formatTime(shift.waktuBuka)} - {shift.waktuTutup ? formatTime(shift.waktuTutup) : 'Sekarang'}
                        </div>
                      </td>
                      <td className="font-semibold text-gray-700">{shift.user?.name}</td>
                      <td className="text-gray-600">{formatCurrency(shift.saldoAwal)}</td>
                      <td className="font-bold text-gray-800">
                        {shift.saldoSistem !== null ? formatCurrency(shift.saldoSistem) : '-'}
                      </td>
                      <td className="font-bold text-primary">
                        {shift.saldoFisikLaci !== null ? formatCurrency(shift.saldoFisikLaci) : '-'}
                      </td>
                      <td>
                        {shift.selisih !== null ? (
                          <span className={`font-bold px-2 py-1 rounded text-xs ${
                            shift.selisih === 0 ? 'bg-gray-100 text-gray-600' :
                            shift.selisih > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                          }`}>
                            {shift.selisih > 0 ? '+' : ''}{formatCurrency(shift.selisih)}
                          </span>
                        ) : '-'}
                      </td>
                      <td>
                        <div className="flex flex-col gap-1">
                          {shift.status === 'Closed' ? (
                            <span className="badge bg-green-100 text-green-700 flex items-center gap-1 w-max border border-green-200">
                              <CheckCircle size={12} /> Selesai
                            </span>
                          ) : (
                            <span className="badge bg-blue-100 text-blue-700 flex items-center gap-1 w-max border border-blue-200">
                              <Play size={12} /> Aktif
                            </span>
                          )}
                          {shift.isBlindCount && shift.status === 'Closed' && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-slate-800 text-amber-300 font-black flex items-center gap-0.5 w-max">
                              <EyeOff size={9} /> Blind Count ✓
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {shift.status === 'Open' && (
                            <button
                              className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg text-xs font-bold transition-all border border-amber-200 inline-flex items-center gap-1"
                              onClick={() => handleOpenForceCloseModal(shift)}
                              title="Tutup Paksa Shift (Khusus Admin/Supervisor)"
                            >
                              <ShieldAlert size={12} /> Force Close
                            </button>
                          )}
                          {shift.status === 'Closed' && shift.cashDenominations && (
                            <button
                              className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-bold transition-all border border-indigo-200 inline-flex items-center gap-1"
                              onClick={() => handleOpenDenomModal(shift)}
                              title="Lihat Detail Pecahan Uang Blind Count"
                            >
                              <Banknote size={12} /> Pecahan
                            </button>
                          )}
                          <button
                            className="px-2.5 py-1 bg-slate-100 hover:bg-indigo-50 hover:text-indigo-600 text-slate-700 rounded-lg text-xs font-bold transition-all border border-slate-200 inline-flex items-center gap-1"
                            onClick={() => handleDownloadShiftSlip(shift)}
                            title="Unduh Dokumen Berita Acara Shift PDF"
                          >
                            <Download size={12} /> Slip PDF
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* ── MODAL FORCE CLOSE SHIFT (ADMIN / OWNER) ────────────────────────── */}
      {isForceCloseModalOpen && selectedShiftToForceClose && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-5 sm:p-6 max-w-md w-full border border-slate-100 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center font-bold">
                  <ShieldAlert size={20} />
                </div>
                <div>
                  <h4 className="font-black text-slate-900 text-base">Tutup Shift Paksa (Force Close)</h4>
                  <p className="text-[11px] text-slate-500">
                    Kasir: <strong>{selectedShiftToForceClose.user?.name}</strong> • Shift #{selectedShiftToForceClose.id}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsForceCloseModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-3 bg-amber-50 rounded-2xl border border-amber-200 text-xs text-amber-900 space-y-1">
              <div className="font-bold flex items-center gap-1">
                <AlertTriangle size={14} className="text-amber-600" /> Perhatian Supervisor / Admin:
              </div>
              <p className="text-[11px] text-amber-800 leading-relaxed">
                Fitur ini digunakan saat kasir lupa menutup shift atau berhalangan hadir. Masukkan uang fisik yang telah dihitung dari laci kasir untuk rekonsiliasi.
              </p>
            </div>

            <div className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-2xl border border-slate-100">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold block">Modal Awal Kas:</span>
                  <span className="font-bold text-slate-800">{formatCurrency(selectedShiftToForceClose.saldoAwal)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 font-bold block">Kas Sistem (Ekspektasi):</span>
                  <span className="font-black text-indigo-600 text-sm">{formatCurrency(forceCloseSummary?.expectedCash || selectedShiftToForceClose.saldoAwal)}</span>
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Saldo Uang Fisik Aktual di Laci (Rp)</label>
                <input
                  type="number"
                  min={0}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 font-black text-slate-900 text-sm outline-none focus:border-indigo-500"
                  value={forceCloseForm.saldoFisikLaci}
                  onChange={e => setForceCloseForm({ ...forceCloseForm, saldoFisikLaci: e.target.value })}
                  placeholder="0"
                />
                <div className="mt-1 flex justify-between items-center text-[11px]">
                  <span className="text-slate-500 font-medium">Selisih Uang Kas:</span>
                  {(() => {
                    const expected = Number(forceCloseSummary?.expectedCash || selectedShiftToForceClose.saldoAwal || 0);
                    const actual = Number(forceCloseForm.saldoFisikLaci || 0);
                    const diff = actual - expected;
                    return (
                      <span className={`font-black ${diff === 0 ? 'text-slate-600' : diff > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {diff === 0 ? '0 (Klop / Seimbang)' : `${diff > 0 ? '+' : ''}${formatCurrency(diff)} (${diff > 0 ? 'Lebih' : 'Kurang'})`}
                      </span>
                    );
                  })()}
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Catatan Berita Acara Supervisor</label>
                <textarea
                  rows={2}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-medium text-slate-900 outline-none focus:border-indigo-500 resize-none text-xs"
                  value={forceCloseForm.catatan}
                  onChange={e => setForceCloseForm({ ...forceCloseForm, catatan: e.target.value })}
                  placeholder="Contoh: Ditutup oleh Supervisor karena kasir pulang darurat."
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsForceCloseModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-all"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={savingForceClose}
                onClick={handleSaveForceClose}
                className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs shadow-md transition-all active:scale-95 flex items-center gap-1.5"
              >
                <Save size={14} />
                {savingForceClose ? 'Memproses...' : 'Konfirmasi Tutup Shift Paksa'}
              </button>
            </div>
          </div>
        </div>
      )}

      <OpenShiftModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={fetchData}
        mode={modalMode}
      />

      {/* ── DENOMINATION BREAKDOWN MODAL (OWNER AUDIT) ────────────────────────── */}
      {isDenomModalOpen && selectedDenomShift && (() => {
        const DENOM_LABELS: Record<string, string> = {
          '100000': 'Rp 100.000 (Merah)',
          '50000':  'Rp 50.000 (Biru)',
          '20000':  'Rp 20.000 (Hijau)',
          '10000':  'Rp 10.000 (Ungu)',
          '5000':   'Rp 5.000 (Kuning)',
          '2000':   'Rp 2.000 (Abu)',
          '1000':   'Rp 1.000 (Krem)',
          'coins':  'Uang Koin'
        };

        let denomData: Record<string, number> = {};
        try {
          denomData = typeof selectedDenomShift.cashDenominations === 'string'
            ? JSON.parse(selectedDenomShift.cashDenominations)
            : (selectedDenomShift.cashDenominations || {});
        } catch { denomData = {}; }

        const denomEntries = Object.entries(denomData).filter(([, count]) => Number(count) > 0);

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl border border-slate-100 overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-indigo-50/50">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center">
                    <Banknote size={18} />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">Rincian Pecahan Kas Fisik</h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">Shift #{selectedDenomShift.id} · {selectedDenomShift.user?.name || 'Kasir'}</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsDenomModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-white border border-slate-100 text-slate-400 hover:text-slate-600 flex items-center justify-center shadow-sm"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="p-4 space-y-2.5">
                {selectedDenomShift.isBlindCount && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-[11px] text-amber-800 font-semibold flex items-center gap-2">
                    <EyeOff size={13} className="text-amber-600" />
                    Data ini direkam via Blind Count — kasir menghitung tanpa melihat saldo sistem.
                  </div>
                )}

                {denomEntries.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-4">Tidak ada rincian pecahan tersimpan.</p>
                ) : (
                  <div className="space-y-1.5">
                    {denomEntries.map(([key, count]) => {
                      const nilai = key === 'coins' ? Number(count) : Number(key) * Number(count);
                      return (
                        <div key={key} className="flex justify-between items-center text-xs py-1.5 px-2 rounded-lg hover:bg-slate-50">
                          <span className="text-slate-600 font-medium">{DENOM_LABELS[key] || key}</span>
                          <div className="text-right">
                            {key !== 'coins' && <span className="text-slate-400 mr-2">× {count} lembar</span>}
                            <span className="font-bold text-slate-800">Rp {nilai.toLocaleString('id-ID')}</span>
                          </div>
                        </div>
                      );
                    })}
                    <div className="border-t border-dashed border-slate-200 pt-2 flex justify-between font-black text-sm text-indigo-700">
                      <span>Total Fisik Tercatat:</span>
                      <span>Rp {(selectedDenomShift.saldoFisikLaci || 0).toLocaleString('id-ID')}</span>
                    </div>
                    {selectedDenomShift.catatan && (
                      <div className="bg-slate-50 rounded-xl p-2.5 text-xs text-slate-600 border border-slate-100">
                        <span className="font-bold text-slate-500 block text-[10px] uppercase mb-1">Catatan Kasir:</span>
                        {selectedDenomShift.catatan}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default ShiftHistoryView;


