import React, { useState, useEffect, useContext } from 'react';
import { QrCode, CheckCircle2, AlertCircle, Save, Trash2 } from 'lucide-react';
import { POSContext } from '../../context/POSContext';
import { toast } from '../../utils/alert';
import LocalQRCode from '../LocalQRCode';

export const SettingsQrisConfig: React.FC = () => {
  const posContext = useContext(POSContext);
  const [payload, setPayload] = useState('');
  const [hasCustomQris, setHasCustomQris] = useState(false);
  const [isMidtransEnabled, setIsMidtransEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadConfig = async () => {
    if (!posContext?.token) return;
    try {
      const res = await fetch('/api/payments/qris-config', {
        headers: { Authorization: `Bearer ${posContext.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setPayload(data.qrisStaticPayload || '');
        setHasCustomQris(Boolean(data.hasCustomQris));
        setIsMidtransEnabled(Boolean(data.isMidtransEnabled));
      }
    } catch (err) {
      console.warn('Failed to fetch QRIS config:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, [posContext?.token]);

  const handleSave = async (nextPayload: string) => {
    if (!posContext?.token) return;
    setSaving(true);
    try {
      const res = await fetch('/api/payments/qris-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext.token}`
        },
        body: JSON.stringify({ qrisStaticPayload: nextPayload.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan QRIS Statis');
      setPayload(data.qrisStaticPayload || '');
      setHasCustomQris(Boolean(data.hasCustomQris));
      toast(data.message || 'Konfigurasi QRIS berhasil disimpan!', 'success');
    } catch (err: any) {
      toast(err.message || 'Gagal menyimpan QRIS Statis', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black border ${
            hasCustomQris
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}>
            {hasCustomQris ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
            {hasCustomQris ? 'QRIS Dinamis EMVCo Aktif (0% Fee)' : 'QRIS Statis Belum Diatur'}
          </span>
          {isMidtransEnabled && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-indigo-50 text-indigo-700 border border-indigo-200">
              Midtrans BYOK Aktif
            </span>
          )}
        </div>
      </div>

      <p className="text-xs text-slate-600 leading-relaxed">
        Tempel teks payload QRIS Statis toko Anda (hasil scan QRIS BCA/BRI/GoPay/Dana/Bank lain yang diawali <code className="px-1 py-0.5 bg-white rounded border border-slate-200 font-mono text-[11px]">000201...</code>).
        CodePOS otomatis mengubahnya menjadi <strong>QRIS Dinamis ber-nominal tepat (termasuk ongkir delivery)</strong> tanpa biaya MDR tambahan.
      </p>

      <div>
        <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
          Payload String QRIS Statis (Standar EMVCo Indonesia)
        </label>
        <textarea
          rows={3}
          disabled={loading}
          value={payload}
          onChange={(e) => setPayload(e.target.value)}
          placeholder="00020101021126610014ID.CO.QRIS.WWW..."
          className="w-full p-3 bg-white border border-slate-200 focus:border-indigo-500 rounded-xl text-xs font-mono text-slate-800 outline-none resize-none"
        />
      </div>

      {hasCustomQris && payload.trim().startsWith('000201') && (
        <div className="bg-white rounded-xl p-3 border border-slate-200 flex items-center gap-3">
          <LocalQRCode value={payload.trim()} size={110} className="w-20 h-20 object-contain shrink-0" />
          <div className="text-xs text-slate-600 space-y-1">
            <div className="font-bold text-slate-900 flex items-center gap-1">
              <QrCode size={14} className="text-indigo-600" /> Preview QRIS Merchant Aktif
            </div>
            <p className="text-[11px] text-slate-500">
              Siap digunakan otomatis di Checkout Kasir POS, Delivery COD/QRIS, Struk, dan halaman Lacak Pelanggan.
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={saving || loading}
          onClick={() => handleSave(payload)}
          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 transition shadow-xs"
        >
          <Save size={14} /> {saving ? 'Menyimpan...' : 'Simpan QRIS Statis'}
        </button>
        {hasCustomQris && (
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave('')}
            className="px-3 py-2 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-rose-600 text-xs font-bold flex items-center gap-1 transition"
          >
            <Trash2 size={13} /> Hapus
          </button>
        )}
      </div>
    </div>
  );
};

export default SettingsQrisConfig;
