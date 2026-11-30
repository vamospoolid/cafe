import React, { useState, useEffect } from 'react';
import { X, Sparkles, CheckCircle2, Coffee, Grid, DollarSign, RefreshCw, Sliders } from 'lucide-react';
import { getAuthHeaders } from '../utils/authToken';
import { toast } from '../utils/alert';

interface CafeSetupWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCompleted: () => void;
  initialSettings?: any;
}

export const CafeSetupWizardModal: React.FC<CafeSetupWizardModalProps> = ({
  isOpen,
  onClose,
  onCompleted,
  initialSettings
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [saving, setSaving] = useState(false);

  const [storeName, setStoreName] = useState(initialSettings?.storeName || '');
  const [address, setAddress] = useState(initialSettings?.address || '');
  const [phone, setPhone] = useState(initialSettings?.phone || '');
  const [timezone, setTimezone] = useState(initialSettings?.timezone || 'Asia/Jakarta');
  const [currency, setCurrency] = useState(initialSettings?.currency || 'IDR');
  const [taxPercentage, setTaxPercentage] = useState<number>(Number(initialSettings?.taxRate ?? 10));
  const [servicePercentage, setServicePercentage] = useState<number>(Number(initialSettings?.serviceCharge ?? 0));
  const [includeTax, setIncludeTax] = useState<boolean>(Boolean(initialSettings?.includeTax ?? false));
  const [dailyRevenueTarget, setDailyRevenueTarget] = useState<number>(1500000);

  const [tableCount, setTableCount] = useState<number>(8);
  const [tableCapacity, setTableCapacity] = useState<number>(4);
  const [seedDefaultCategories, setSeedDefaultCategories] = useState<boolean>(true);
  const [cloneDefaultModifiers, setCloneDefaultModifiers] = useState<boolean>(true);
  const [cloneDefaultSop, setCloneDefaultSop] = useState<boolean>(true);

  useEffect(() => {
    if (isOpen && initialSettings) {
      setStoreName(initialSettings.storeName || '');
      setAddress(initialSettings.address || '');
      setPhone(initialSettings.phone || '');
      setTimezone(initialSettings.timezone || 'Asia/Jakarta');
      setCurrency(initialSettings.currency || 'IDR');
      setTaxPercentage(Number(initialSettings.taxRate ?? 10));
      setServicePercentage(Number(initialSettings.serviceCharge ?? 0));
      setIncludeTax(Boolean(initialSettings.includeTax ?? false));
    }
  }, [isOpen, initialSettings]);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    setSaving(true);
    try {
      const tables = Array.from({ length: Math.max(0, Math.min(100, Number(tableCount) || 0)) }, (_, idx) => {
        const num = idx + 1;
        return {
          tableNo: String(num),
          name: `Meja ${num}`,
          capacity: Math.max(1, Number(tableCapacity) || 4)
        };
      });

      const categories = seedDefaultCategories
        ? [
            { name: 'Kopi & Espresso', stationTarget: 'BAR' },
            { name: 'Minuman Non-Kopi', stationTarget: 'BAR' },
            { name: 'Makanan Berat', stationTarget: 'KITCHEN' },
            { name: 'Snack & Pastry', stationTarget: 'KITCHEN' }
          ]
        : [];

      const res = await fetch('/api/settings/setup-wizard', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          profile: {
            storeName: storeName.trim() || undefined,
            address: address.trim() || undefined,
            phone: phone.trim() || undefined,
            timezone,
            currency,
            taxPercentage,
            servicePercentage,
            includeTax,
            dailyRevenueTarget: dailyRevenueTarget > 0 ? dailyRevenueTarget : undefined
          },
          categories,
          tables,
          cloneDefaultModifiers,
          cloneDefaultSop
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || 'Gagal menyimpan Setup Wizard Cafe.', 'error');
        return;
      }

      toast(data.message || 'Setup Wizard Kafe selesai diterapkan!', 'success');
      onCompleted();
      onClose();
    } catch {
      toast('Terjadi kesalahan jaringan saat menyimpan wizard.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-4 bg-gradient-to-r from-indigo-950 to-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-400/20 text-amber-300 flex items-center justify-center">
              <Sparkles size={18} />
            </div>
            <div>
              <h3 className="font-black text-sm sm:text-base">Setup Wizard Mandiri Kafe</h3>
              <p className="text-[11px] text-indigo-200">Langkah {step} dari 3 — Aman dijalankan ulang (Idempoten)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-6 pt-3 pb-2 bg-slate-50 border-b border-slate-100 flex gap-2">
          {[
            { id: 1, label: '1. Pajak & Target' },
            { id: 2, label: '2. Meja & QR' },
            { id: 3, label: '3. Preset Kafe' }
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id as 1 | 2 | 3)}
              className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                step === s.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {step === 1 && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Nama Kafe</label>
                  <input
                    type="text"
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Contoh: Kopi Senja"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Nomor Telepon / WhatsApp</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0812xxxxxxxx"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Alamat Outlet</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Jl. Merdeka No. 12"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Zona Waktu</label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold bg-white"
                  >
                    <option value="Asia/Jakarta">WIB (Asia/Jakarta)</option>
                    <option value="Asia/Makassar">WITA (Asia/Makassar)</option>
                    <option value="Asia/Jayapura">WIT (Asia/Jayapura)</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Mata Uang</label>
                  <input
                    type="text"
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                    maxLength={5}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1 flex items-center gap-1">
                    <DollarSign size={12} /> Target Omzet Harian
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    value={dailyRevenueTarget}
                    onChange={(e) => setDailyRevenueTarget(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Pajak / PB1 (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={taxPercentage}
                    onChange={(e) => setTaxPercentage(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Service Charge (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    value={servicePercentage}
                    onChange={(e) => setServicePercentage(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeTax}
                  onChange={(e) => setIncludeTax(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Harga menu sudah termasuk pajak (Tax Inclusive)
              </label>
            </>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="p-3.5 bg-indigo-50 border border-indigo-100 rounded-2xl flex items-start gap-3">
                <Grid size={18} className="text-indigo-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-indigo-950">Pembuatan Meja & QR Code Otomatis</div>
                  <p className="text-indigo-700 mt-0.5">
                    Meja yang sudah ada tidak akan ditimpa. Sistem hanya membuat nomor meja baru yang belum terdaftar.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Jumlah Meja Kafe</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={tableCount}
                    onChange={(e) => setTableCount(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-bold text-sm"
                  />
                  <span className="text-[11px] text-slate-400 mt-1 block">Contoh: 8 menghasilkan Meja 1 s/d Meja 8</span>
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Kapasitas Default / Meja</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={tableCapacity}
                    onChange={(e) => setTableCapacity(Number(e.target.value) || 4)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-bold text-sm"
                  />
                  <span className="text-[11px] text-slate-400 mt-1 block">Jumlah kursi per meja</span>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <label className="p-3.5 rounded-2xl border border-slate-200 flex items-start gap-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={seedDefaultCategories}
                  onChange={(e) => setSeedDefaultCategories(e.target.checked)}
                  className="mt-1 rounded border-slate-300 text-indigo-600"
                />
                <div>
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <Coffee size={14} className="text-amber-600" /> Buat Kategori Standar Kafe (BAR &amp; KITCHEN)
                  </div>
                  <p className="text-slate-500 mt-0.5">
                    Membuat kategori Kopi &amp; Espresso (Bar), Minuman Non-Kopi (Bar), Makanan Berat (Kitchen), Snack &amp; Pastry (Kitchen).
                  </p>
                </div>
              </label>

              <label className="p-3.5 rounded-2xl border border-slate-200 flex items-start gap-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={cloneDefaultModifiers}
                  onChange={(e) => setCloneDefaultModifiers(e.target.checked)}
                  className="mt-1 rounded border-slate-300 text-indigo-600"
                />
                <div>
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <Sliders size={14} className="text-indigo-600" /> Clone Template Add-on &amp; Topping Minuman
                  </div>
                  <p className="text-slate-500 mt-0.5">
                    Mengisi pilihan add-on awal (Extra Espresso Shot, Oat Milk, Syrup, Boba) yang dapat diedit di Pengaturan.
                  </p>
                </div>
              </label>

              <label className="p-3.5 rounded-2xl border border-slate-200 flex items-start gap-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={cloneDefaultSop}
                  onChange={(e) => setCloneDefaultSop(e.target.checked)}
                  className="mt-1 rounded border-slate-300 text-indigo-600"
                />
                <div>
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <CheckCircle2 size={14} className="text-emerald-600" /> Aktifkan Preset Checklist SOP Barista &amp; Kasir
                  </div>
                  <p className="text-slate-500 mt-0.5">
                    Menyiapkan daftar tugas buka/tutup kafe di Apps Staf bila belum ada konfigurasi SOP sebelumnya.
                  </p>
                </div>
              </label>
            </div>
          )}
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (step > 1 ? setStep((step - 1) as 1 | 2) : onClose())}
            className="px-4 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs font-bold hover:bg-slate-100 cursor-pointer"
          >
            {step > 1 ? 'Sebelumnya' : 'Tutup'}
          </button>

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((step + 1) as 2 | 3)}
              className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm cursor-pointer"
            >
              Lanjut →
            </button>
          ) : (
            <button
              type="button"
              disabled={saving}
              onClick={handleSubmit}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-black shadow-sm flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
              <span>{saving ? 'Menyimpan...' : 'Terapkan Konfigurasi Kafe'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default CafeSetupWizardModal;
