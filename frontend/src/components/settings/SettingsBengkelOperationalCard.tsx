import React, { useState, useEffect } from 'react';
import { Wrench, Percent, ShieldCheck, Save, RefreshCw, MessageSquare, FileText } from 'lucide-react';
import { toast } from '../../utils/alert';

interface SettingsBengkelOperationalCardProps {
  token: string;
  receiptFooter: string;
  onReceiptFooterChange: (value: string) => void;
  storeName?: string;
}

interface BengkelConfigState {
  enableCommission: boolean;
  defaultCommissionPercent: number;
  requireMechanicOnService: boolean;
  commissionBase: 'SERVICE_ONLY' | 'SERVICE_AND_PARTS';
}

export const SettingsBengkelOperationalCard: React.FC<SettingsBengkelOperationalCardProps> = ({
  token,
  receiptFooter,
  onReceiptFooterChange,
  storeName = 'Bengkel Anda',
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<BengkelConfigState>({
    enableCommission: true,
    defaultCommissionPercent: 20,
    requireMechanicOnService: false,
    commissionBase: 'SERVICE_ONLY',
  });

  useEffect(() => {
    if (!token) return;
    let active = true;
    const fetchConfig = async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/bengkel/mechanics/settings', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && active) {
          const data = await res.json();
          const bc = data?.config || data || {};
          const rawRate = typeof bc.defaultCommissionRate === 'number' ? bc.defaultCommissionRate : 0.2;
          setConfig({
            enableCommission: bc.enableCommission !== undefined ? Boolean(bc.enableCommission) : true,
            defaultCommissionPercent: Math.round(rawRate * 100),
            requireMechanicOnService: Boolean(bc.requireMechanicOnService),
            commissionBase: bc.commissionBase === 'SERVICE_AND_PARTS' ? 'SERVICE_AND_PARTS' : 'SERVICE_ONLY',
          });
        }
      } catch (err) {
        console.error('Failed to load BengkelConfig:', err);
      } finally {
        if (active) setLoading(false);
      }
    };
    fetchConfig();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSaveBengkelConfig = async () => {
    setSaving(true);
    try {
      const clampedPct = Math.max(0, Math.min(100, Number(config.defaultCommissionPercent) || 0));
      const res = await fetch('/api/bengkel/mechanics/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          enableCommission: config.enableCommission,
          defaultCommissionRate: clampedPct / 100,
          requireMechanicOnService: config.requireMechanicOnService,
          commissionBase: config.commissionBase,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || 'Gagal menyimpan pengaturan operasional bengkel', 'error');
        return;
      }
      toast('Pengaturan komisi & operasional bengkel berhasil disimpan!', 'success');
    } catch {
      toast('Gagal menghubungi server', 'error');
    } finally {
      setSaving(false);
    }
  };

  const sampleWaTemplate = `Halo Pelanggan ${storeName}, kendaraan Anda ([PLAT_NOMOR]) dengan No. SPK [NO_SPK] telah SELESAI diservis dan siap diambil. Total tagihan: [TOTAL_TAGIHAN]. Garansi servis berlaku sesuai catatan nota. Terima kasih!`;

  return (
    <div className="bg-white p-5 rounded-2xl border border-indigo-200/80 shadow-sm space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center font-bold border border-orange-100">
            <Wrench size={18} />
          </div>
          <div>
            <div className="font-black text-sm text-slate-800">Konfigurasi Operasional &amp; Komisi Bengkel</div>
            <div className="text-[11px] text-slate-500">
              Atur default komisi mekanik, aturan wajib pilih mekanik di SPK, dan klausul garansi nota servis
            </div>
          </div>
        </div>
        <span className="text-[10px] font-black px-2.5 py-1 rounded-full bg-orange-50 text-orange-700 border border-orange-200">
          SOP BENGKEL
        </span>
      </div>

      {loading ? (
        <div className="py-6 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
          <RefreshCw size={14} className="animate-spin text-indigo-500" />
          <span>Memuat konfigurasi bengkel...</span>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Toggle Komisi Otomatis */}
          <label className="flex items-start justify-between gap-4 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer select-none">
            <div className="space-y-1 flex-1">
              <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                <Percent size={14} className="text-indigo-600" />
                <span>Aktifkan Perhitungan Komisi Mekanik Otomatis</span>
              </div>
              <p className="text-[11px] text-slate-500">
                Setiap SPK yang dibayar lunas akan otomatis mengkreditkan saldo komisi ke profil mekanik yang mengerjakan jasa.
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.enableCommission}
              onChange={(e) => setConfig((prev) => ({ ...prev, enableCommission: e.target.checked }))}
              className="w-5 h-5 mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Default Komisi % */}
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                Default Persentase Komisi Mekanik Baru
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={config.defaultCommissionPercent}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      defaultCommissionPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                    }))
                  }
                  className="form-control text-sm font-black w-24 text-center bg-white"
                />
                <span className="text-xs font-bold text-slate-600">% dari dasar komisi</span>
              </div>
              <p className="text-[10px] text-slate-400">
                Tarif individual per mekanik tetap dapat disesuaikan di menu Mekanik &amp; Komisi.
              </p>
            </div>

            {/* Dasar Perhitungan Komisi */}
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                Dasar Perhitungan Komisi
              </label>
              <select
                value={config.commissionBase}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    commissionBase: e.target.value === 'SERVICE_AND_PARTS' ? 'SERVICE_AND_PARTS' : 'SERVICE_ONLY',
                  }))
                }
                className="form-control text-xs font-bold bg-white"
              >
                <option value="SERVICE_ONLY">Jasa Servis Saja (Rekomendasi)</option>
                <option value="SERVICE_AND_PARTS">Jasa Servis + Suku Cadang</option>
              </select>
              <p className="text-[10px] text-slate-400">
                Standar industri bengkel menghitung komisi mekanik dari komponen Jasa Servis.
              </p>
            </div>
          </div>

          {/* Toggle Wajib Mekanik */}
          <label className="flex items-start justify-between gap-4 p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 cursor-pointer select-none">
            <div className="space-y-1 flex-1">
              <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-emerald-600" />
                <span>Wajib Pilih Mekanik pada Setiap Item Jasa SPK</span>
              </div>
              <p className="text-[11px] text-slate-500">
                Mencegah kasir menerbitkan SPK jasa tanpa menetapkan mekanik penanggung jawab (rekomendasi untuk akurasi KPI &amp; komisi).
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.requireMechanicOnService}
              onChange={(e) => setConfig((prev) => ({ ...prev, requireMechanicOnService: e.target.checked }))}
              className="w-5 h-5 mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
          </label>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveBengkelConfig}
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
              <span>{saving ? 'Menyimpan...' : 'Simpan Aturan Komisi Bengkel'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Klausul Garansi Servis pada Nota (Sync dengan receiptFooter) */}
      <div className="pt-4 border-t border-slate-100 space-y-2">
        <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
          <FileText size={14} className="text-indigo-600" />
          <span>Klausul Garansi Servis (Dicetak di Bawah Nota &amp; Struk SPK)</span>
        </label>
        <textarea
          rows={2}
          value={receiptFooter || ''}
          onChange={(e) => onReceiptFooterChange(e.target.value)}
          placeholder="Contoh: Garansi jasa servis berlaku 7 hari kerja dengan membawa nota SPK ini. Suku cadang kelistrikan tidak bergaransi."
          className="form-control text-xs bg-slate-50/70 focus:bg-white"
        />
        <p className="text-[10.5px] text-slate-400">
          Perubahan klausul garansi tersimpan bersama tombol <strong>Simpan Pengaturan</strong> di bagian bawah halaman.
        </p>
      </div>

      {/* Preview Template Pesan WA SPK */}
      <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200/80 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-black text-emerald-900 flex items-center gap-1.5">
            <MessageSquare size={13} className="text-emerald-600" />
            Format Otomatis Notifikasi WhatsApp SPK Selesai
          </span>
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
            Aktif di Papan SPK &amp; Riwayat
          </span>
        </div>
        <p className="text-[11px] text-emerald-800/90 font-medium leading-relaxed bg-white/80 p-2.5 rounded-lg border border-emerald-100">
          {sampleWaTemplate}
        </p>
      </div>
    </div>
  );
};
