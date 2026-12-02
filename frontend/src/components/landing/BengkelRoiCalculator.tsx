import React, { useState } from 'react';
import { Calculator, TrendingUp, Clock, ShieldCheck, ArrowRight, Sparkles } from 'lucide-react';

interface BengkelRoiCalculatorProps {
  onStartTrial: () => void;
}

export const BengkelRoiCalculator: React.FC<BengkelRoiCalculatorProps> = ({ onStartTrial }) => {
  const [unitsPerDay, setUnitsPerDay] = useState(12);
  const [avgTicket, setAvgTicket] = useState(150000);
  const [mechanicsCount, setMechanicsCount] = useState(3);

  // Conservative, realistic commercial assumptions (26 working days/month)
  const monthlyRevenue = unitsPerDay * avgTicket * 26;
  // Auto-WA oil reminder brings back ~12% extra repeat service visits per month
  const extraRepeatRevenue = Math.round(monthlyRevenue * 0.12);
  // Server-locked 3-tier pricing & real-time part deduction prevents ~2% stock/price leakage
  const leakageSaved = Math.round(monthlyRevenue * 0.02);
  const totalMonthlyGain = extraRepeatRevenue + leakageSaved;
  // Automated commission + Z-report saves ~5 hours/month per mechanic + 3 hours owner recap
  const hoursSavedPerMonth = mechanicsCount * 4 + 6;
  const growthYearlyMonthlyCost = 137000;
  const roiMultiple = Math.max(1, Math.round(totalMonthlyGain / growthYearlyMonthlyCost));

  return (
    <section id="roi" className="py-20 bg-[#F8FAFC]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto mb-12">
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-xs font-extrabold uppercase tracking-wider">
            <Calculator size={13} />
            Simulasi Balik Modal Bengkel
          </span>
          <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-2">
            Hitung Potensi Tambahan Omzet &amp; Kebocoran yang Bisa Diamankan
          </h2>
          <p className="text-sm sm:text-base text-slate-500">
            Geser angka sesuai kondisi bengkel Anda hari ini untuk melihat seberapa cepat langganan CodeNusa balik modal.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left Sliders */}
          <div className="lg:col-span-6 bg-white rounded-[2rem] border border-slate-200 p-6 sm:p-8 shadow-sm flex flex-col justify-between space-y-6 text-left">
            <div className="space-y-6">
              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="text-xs sm:text-sm font-bold text-slate-700">
                    Rata-rata Kendaraan Servis / Hari
                  </label>
                  <span className="px-3 py-1 rounded-xl bg-orange-50 border border-orange-200 text-orange-700 font-black text-sm font-mono">
                    {unitsPerDay} unit / hari
                  </span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={60}
                  step={1}
                  value={unitsPerDay}
                  onChange={e => setUnitsPerDay(Number(e.target.value))}
                  className="w-full accent-orange-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                  <span>4 unit (Bengkel 1 Pit)</span>
                  <span>30 unit (Ramai)</span>
                  <span>60 unit (Besar)</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="text-xs sm:text-sm font-bold text-slate-700">
                    Rata-rata Nilai Nota per Kendaraan
                  </label>
                  <span className="px-3 py-1 rounded-xl bg-slate-100 border border-slate-200 text-slate-900 font-black text-sm font-mono">
                    Rp {avgTicket.toLocaleString('id-ID')}
                  </span>
                </div>
                <input
                  type="range"
                  min={50000}
                  max={1000000}
                  step={25000}
                  value={avgTicket}
                  onChange={e => setAvgTicket(Number(e.target.value))}
                  className="w-full accent-orange-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                  <span>Rp 50rb (Ganti Oli)</span>
                  <span>Rp 250rb (Motor+Part)</span>
                  <span>Rp 1 Jt (Bengkel Mobil)</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="text-xs sm:text-sm font-bold text-slate-700">
                    Jumlah Mekanik Aktif
                  </label>
                  <span className="px-3 py-1 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 font-black text-sm font-mono">
                    {mechanicsCount} mekanik
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={15}
                  step={1}
                  value={mechanicsCount}
                  onChange={e => setMechanicsCount(Number(e.target.value))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-400 mt-1">
                  <span>1 Mekanik</span>
                  <span>5 Mekanik</span>
                  <span>15 Mekanik</span>
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 text-[11px] text-slate-500 leading-relaxed">
              *Perhitungan konservatif berbasis 26 hari kerja/bulan: estimasi +12% repeat order dari auto-reminder ganti oli WhatsApp &amp; pencegahan 2% kebocoran stok/selisih harga sparepart.
            </div>
          </div>

          {/* Right Impact Card */}
          <div className="lg:col-span-6 bg-gradient-to-br from-[#090D16] via-[#111827] to-[#172033] text-white rounded-[2rem] border border-slate-800 p-6 sm:p-8 shadow-xl flex flex-col justify-between text-left">
            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-[11px] font-extrabold mb-4">
                <Sparkles size={13} />
                Estimasi Dampak Bulanan Bengkel Anda
              </div>

              <div className="text-xs text-slate-400 font-semibold">
                Potensi Nilai Tambahan &amp; Penghematan / Bulan
              </div>
              <div className="text-3xl sm:text-4xl font-black text-emerald-400 font-mono mt-1 mb-5">
                + Rp {totalMonthlyGain.toLocaleString('id-ID')}
                <span className="text-sm font-semibold text-slate-400 font-sans"> /bulan</span>
              </div>

              <div className="space-y-3 mb-6">
                <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <TrendingUp size={18} className="text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-white">Repeat Order Auto-WA Ganti Oli</div>
                      <div className="text-[11px] text-slate-400">Estimasi +12% pelanggan balik rutin</div>
                    </div>
                  </div>
                  <div className="text-sm font-black font-mono text-emerald-300 shrink-0">
                    +Rp {extraRepeatRevenue.toLocaleString('id-ID')}
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck size={18} className="text-orange-400 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-white">Kebocoran Part &amp; Harga Dicegah</div>
                      <div className="text-[11px] text-slate-400">Stok potong otomatis + harga server</div>
                    </div>
                  </div>
                  <div className="text-sm font-black font-mono text-orange-300 shrink-0">
                    +Rp {leakageSaved.toLocaleString('id-ID')}
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Clock size={18} className="text-indigo-400 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-white">Waktu Rekap Komisi &amp; Kas Dihemat</div>
                      <div className="text-[11px] text-slate-400">Tanpa hitung manual nota akhir bulan</div>
                    </div>
                  </div>
                  <div className="text-sm font-black font-mono text-indigo-300 shrink-0">
                    ~{hoursSavedPerMonth} jam/bln
                  </div>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-white/10 space-y-4">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">
                  Biaya Paket Growth (Tahunan): <strong className="text-white">Rp 137.000/bln</strong> (Rp 4.500/hari)
                </span>
                <span className="px-2.5 py-1 rounded-full bg-orange-500/20 border border-orange-400/40 text-orange-300 font-black">
                  ~{roiMultiple}x Nilai Balik
                </span>
              </div>

              <button
                type="button"
                onClick={onStartTrial}
                className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-orange-500 via-amber-500 to-orange-500 hover:from-orange-400 hover:to-amber-400 text-slate-950 font-black text-xs sm:text-sm shadow-lg flex items-center justify-center gap-2 transition-all active:scale-95 cursor-pointer"
              >
                <span>Amankan Omzet Bengkel Saya — Coba Gratis 14 Hari</span>
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default BengkelRoiCalculator;
