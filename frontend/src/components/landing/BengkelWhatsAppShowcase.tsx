import React, { useState } from 'react';
import {
  MessageCircle,
  CheckCheck,
  QrCode,
  ShieldCheck,
  Sparkles,
  ArrowRight,
  ExternalLink,
  Smartphone,
  Clock,
  Zap
} from 'lucide-react';
import { BENGKEL_WA_SCENARIOS } from '../../data/bengkelLandingData';

interface BengkelWhatsAppShowcaseProps {
  onStartTrial: () => void;
}

const formatWaRichLine = (line: string) => {
  const parts = line.split(/(\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('*') && part.endsWith('*')) {
      return (
        <strong key={idx} className="font-bold text-slate-900">
          {part.slice(1, -1)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
};

export const BengkelWhatsAppShowcase: React.FC<BengkelWhatsAppShowcaseProps> = ({ onStartTrial }) => {
  const [activeKey, setActiveKey] = useState(BENGKEL_WA_SCENARIOS[3].key); // Default: OIL_REMINDER (senjata #1)
  const activeScenario = BENGKEL_WA_SCENARIOS.find(s => s.key === activeKey) || BENGKEL_WA_SCENARIOS[0];

  return (
    <section id="whatsapp-otomatis" className="py-20 bg-[#090D16] text-white relative overflow-hidden">
      {/* Subtle Ambient Glows */}
      <div className="absolute top-0 right-1/4 w-[26rem] h-[26rem] bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-0 left-1/4 w-[24rem] h-[24rem] bg-orange-500/10 rounded-full blur-3xl pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto mb-12">
          <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-xs font-extrabold uppercase tracking-wider">
            <MessageCircle size={14} />
            Senjata Repeat Order #1 Khusus Bengkel
          </span>
          <h2 className="text-2xl sm:text-4xl font-black tracking-tight text-white mt-4 mb-3">
            WhatsApp Gateway Otomatis di 5 Momen Kritis Bengkel
          </h2>
          <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
            Gunakan nomor WhatsApp bengkel Anda sendiri (tinggal scan QR seperti WhatsApp Web) —{' '}
            <strong className="text-emerald-300">tanpa biaya tambahan per pesan API</strong>. Pelanggan selalu terinfo &amp; balik ganti oli otomatis.
          </p>
        </div>

        {/* 5 Scenario Tabs */}
        <div className="flex flex-wrap items-center justify-center gap-2 mb-10">
          {BENGKEL_WA_SCENARIOS.map((sc) => {
            const isSelected = sc.key === activeScenario.key;
            return (
              <button
                key={sc.key}
                type="button"
                onClick={() => setActiveKey(sc.key)}
                className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center gap-2 border ${
                  isSelected
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-lg shadow-emerald-500/25 scale-[1.02]'
                    : 'bg-slate-900/80 text-slate-300 border-slate-700/80 hover:border-emerald-500/50 hover:text-white'
                }`}
              >
                <span>{sc.label}</span>
                {sc.key === 'OIL_REMINDER' && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-black ${
                      isSelected ? 'bg-slate-950 text-emerald-300' : 'bg-orange-500/20 text-orange-300'
                    }`}
                  >
                    Favorit
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 2-Column Showcase: Left Info + Right Realistic WA Phone Mockup */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          {/* Left Explanation */}
          <div className="lg:col-span-6 space-y-6 text-left">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-slate-800/90 border border-slate-700 text-[11px] font-bold text-orange-300">
              <Zap size={13} className="text-orange-400" />
              <span>Mode Pengiriman: {activeScenario.mode}</span>
            </div>

            <div>
              <h3 className="text-xl sm:text-3xl font-black text-white leading-snug mb-3">
                {activeScenario.benefitHeadline}
              </h3>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                {activeScenario.benefitDesc}
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2.5 text-xs sm:text-sm">
              <div className="flex items-start gap-2.5 text-slate-200">
                <Clock size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">Pemicu:</strong> {activeScenario.triggerLabel}
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-slate-200">
                <QrCode size={16} className="text-orange-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">Identitas Asli:</strong> Pesan keluar langsung dari nomor WhatsApp resmi bengkel Anda — bukan nomor bot asing.
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-slate-200">
                <ShieldCheck size={16} className="text-indigo-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-white">Template Bebas Edit &amp; Fallback Aman:</strong> Redaksi pesan bisa diubah kapan saja. Bila Gateway sedang offline, tombol fallback <code className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300">wa.me</code> tetap siap 1-klik.
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1">
              <button
                type="button"
                onClick={onStartTrial}
                className="px-6 py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-xs sm:text-sm shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2 transition-all active:scale-95 cursor-pointer"
              >
                <span>Aktifkan WA Otomatis Bengkel (Gratis 14 Hari)</span>
                <ArrowRight size={16} />
              </button>
            </div>
          </div>

          {/* Right Realistic WhatsApp Phone Preview */}
          <div className="lg:col-span-6 flex justify-center">
            <div className="w-full max-w-md rounded-[2.2rem] p-3 bg-slate-800/90 border-2 border-slate-700 shadow-2xl">
              {/* Phone Inner Screen */}
              <div className="rounded-[1.7rem] overflow-hidden bg-[#ECE5DD] text-slate-900 shadow-inner">
                {/* WA Header Bar */}
                <div className="bg-[#075E54] text-white px-4 py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-orange-500 flex items-center justify-center font-black text-xs text-white shadow-sm">
                      JM
                    </div>
                    <div>
                      <div className="text-xs sm:text-sm font-bold leading-tight flex items-center gap-1.5">
                        <span>Bengkel Jaya Motor</span>
                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      </div>
                      <div className="text-[10px] text-emerald-200 flex items-center gap-1">
                        <Smartphone size={10} />
                        <span>Nomor WA Resmi Bengkel • Aktif</span>
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/15 font-bold">
                    {activeScenario.shortLabel}
                  </span>
                </div>

                {/* Chat Body */}
                <div className="p-4 space-y-3 min-h-[330px] flex flex-col justify-between bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px]">
                  <div className="space-y-3">
                    {/* Context Date Pill */}
                    <div className="text-center">
                      <span className="inline-block px-3 py-0.5 rounded-full bg-white/90 text-[10px] font-bold text-slate-500 shadow-xs">
                        Kepada: {activeScenario.customerName} ({activeScenario.customerPlate})
                      </span>
                    </div>

                    {/* Outgoing WA Bubble */}
                    <div className="bg-[#DCF8C6] rounded-2xl rounded-tl-sm p-3.5 shadow-sm border border-emerald-200/80 text-left">
                      {activeScenario.linkPreview && (
                        <div className="mb-2.5 p-2.5 rounded-xl bg-white/85 border-l-4 border-emerald-600 text-[11px]">
                          <div className="font-extrabold text-slate-900 flex items-center justify-between gap-2">
                            <span>{activeScenario.linkPreview.title}</span>
                            <ExternalLink size={12} className="text-emerald-600 shrink-0" />
                          </div>
                          <div className="text-slate-600 mt-0.5">{activeScenario.linkPreview.subtitle}</div>
                          <div className="text-[10px] text-emerald-700 font-mono mt-1 truncate">
                            https://{activeScenario.linkPreview.url}
                          </div>
                        </div>
                      )}

                      <div className="text-xs leading-relaxed text-slate-800 space-y-1">
                        {activeScenario.messageLines.map((line, i) =>
                          line === '' ? (
                            <div key={i} className="h-1.5" />
                          ) : (
                            <div key={i}>{formatWaRichLine(line)}</div>
                          )
                        )}
                      </div>

                      <div className="mt-2 flex items-center justify-end gap-1 text-[10px] text-slate-500 font-semibold">
                        <span>{activeScenario.sentTime} WIB</span>
                        <CheckCheck size={14} className="text-sky-500" />
                      </div>
                    </div>
                  </div>

                  {/* Bottom Status Strip inside mockup */}
                  <div className="mt-2 px-3 py-2 rounded-xl bg-white/95 border border-slate-200 flex items-center justify-between text-[11px]">
                    <span className="flex items-center gap-1.5 font-bold text-emerald-700">
                      <Sparkles size={13} className="text-emerald-600" />
                      Tercatat otomatis di Log WhatsApp &amp; Riwayat Nopol
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default BengkelWhatsAppShowcase;
