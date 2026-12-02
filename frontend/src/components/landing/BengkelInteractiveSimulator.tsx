import React, { useState } from 'react';
import {
  Wrench,
  Users,
  BarChart3,
  ShieldCheck,
  Plus,
  Minus,
  Trash2,
  Clock,
  CheckCircle2,
  MessageCircle,
  Sparkles,
  Award,
  Wallet
} from 'lucide-react';
import {
  BENGKEL_SIMULATOR_CATALOG,
  INITIAL_BENGKEL_STALLS,
  type BengkelPriceTier,
  type BengkelSimItem,
  type BengkelSimStallTicket
} from '../../data/bengkelLandingData';
import { toast } from '../../utils/alert';

interface SimCartRow {
  item: BengkelSimItem;
  qty: number;
}

export const BengkelInteractiveSimulator: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'spk' | 'stall' | 'komisi' | 'zreport'>('spk');
  const [tier, setTier] = useState<BengkelPriceTier>('UMUM');
  const [selectedMechanic, setSelectedMechanic] = useState('Mas Budi (Pit 1)');
  const [plateNumber, setPlateNumber] = useState('DD 4512 AB');
  const [cart, setCart] = useState<SimCartRow[]>([
    { item: BENGKEL_SIMULATOR_CATALOG[0], qty: 1 },
    { item: BENGKEL_SIMULATOR_CATALOG[1], qty: 1 },
    { item: BENGKEL_SIMULATOR_CATALOG[3], qty: 1 }
  ]);
  const [stalls, setStalls] = useState<BengkelSimStallTicket[]>(INITIAL_BENGKEL_STALLS);

  const handleAddItem = (item: BengkelSimItem) => {
    setCart(prev => {
      const exists = prev.find(r => r.item.id === item.id);
      if (exists) {
        return prev.map(r => (r.item.id === item.id ? { ...r, qty: r.qty + 1 } : r));
      }
      return [...prev, { item, qty: 1 }];
    });
  };

  const handleUpdateQty = (id: string, delta: number) => {
    setCart(prev =>
      prev
        .map(r => (r.item.id === id ? { ...r, qty: r.qty + delta } : r))
        .filter(r => r.qty > 0)
    );
  };

  const partsTotal = cart
    .filter(r => r.item.type === 'PART')
    .reduce((sum, r) => sum + r.item.prices[tier] * r.qty, 0);
  const servicesTotal = cart
    .filter(r => r.item.type === 'SERVICE')
    .reduce((sum, r) => sum + r.item.prices[tier] * r.qty, 0);
  const totalBill = partsTotal + servicesTotal;
  const totalHpp = cart.reduce((sum, r) => sum + r.item.hpp * r.qty, 0);
  const totalCommission = cart.reduce(
    (sum, r) => sum + Math.round((r.item.prices[tier] * r.qty * r.item.commissionPct) / 100),
    0
  );
  const netProfitOwner = Math.max(0, totalBill - totalHpp - totalCommission);

  const handleAdvanceStall = (id: string, nextStatus: 'IN_PROGRESS' | 'DONE') => {
    const ticket = stalls.find(t => t.id === id);
    setStalls(prev => prev.map(t => (t.id === id ? { ...t, status: nextStatus } : t)));
    if (ticket && nextStatus === 'DONE') {
      toast(
        `✅ ${ticket.id} (${ticket.plate}) SELESAI! WhatsApp otomatis terkirim ke ${ticket.customer}.`,
        'success'
      );
    }
  };

  const handleCheckoutSimulation = () => {
    if (cart.length === 0) return;
    toast(
      `🧾 SPK ${plateNumber} LUNAS (Rp ${totalBill.toLocaleString('id-ID')})! Komisi ${selectedMechanic.split(' ')[1] || 'Mekanik'} Rp ${totalCommission.toLocaleString('id-ID')} tercatat & Nota Digital terkirim via WA.`,
      'success'
    );
  };

  return (
    <section id="simulator" className="py-20 bg-white border-y border-slate-200/70">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <span className="px-3.5 py-1 bg-orange-50 text-orange-700 border border-orange-200 rounded-full text-xs font-extrabold uppercase tracking-wider">
            Uji Coba Langsung di Browser
          </span>
          <h2 className="text-2xl sm:text-4xl font-black text-slate-900 mt-3 mb-2">
            Simulasi Alur Kerja Bengkel Real-Time
          </h2>
          <p className="text-sm sm:text-base text-slate-500">
            Coba ganti <strong>Tier Harga (Umum/Mitra/Grosir)</strong>, klik sparepart/jasa, atau geser progres pit mekanik untuk melihat komisi &amp; WhatsApp bekerja otomatis.
          </p>
        </div>

        {/* 4 Bengkel Simulator Tabs */}
        <div className="flex items-center justify-start sm:justify-center gap-1.5 p-1.5 bg-slate-100 rounded-2xl max-w-2xl mx-auto mb-8 overflow-x-auto">
          {[
            { id: 'spk', label: '1. Kasir SPK & 3-Tier', icon: Wrench },
            { id: 'stall', label: '2. Papan Pit Mekanik', icon: Users },
            { id: 'komisi', label: '3. Komisi & Laba HPP', icon: Award },
            { id: 'zreport', label: '4. Z-Report Kasir', icon: BarChart3 }
          ].map(tab => {
            const IconComp = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <IconComp size={15} className={isActive ? 'text-orange-400' : 'text-slate-500'} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Simulator Shell */}
        <div className="bg-[#F8FAFC] rounded-[2rem] border border-slate-200 shadow-lg p-5 sm:p-8 min-h-[460px]">
          {/* Window Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-5 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-full bg-rose-400" />
              <span className="w-3 h-3 rounded-full bg-amber-400" />
              <span className="w-3 h-3 rounded-full bg-emerald-400" />
              <span className="text-xs text-slate-500 font-mono ml-2">
                codenusa-bengkel // simulasi-interaktif
              </span>
            </div>
            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
              ● Pajak Default 0% • Harga Server-Authoritative
            </span>
          </div>

          {/* TAB 1: SPK & 3-TIER PRICING */}
          {activeTab === 'spk' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-left">
              <div className="lg:col-span-7 space-y-4">
                {/* Tier & Vehicle Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-white rounded-2xl border border-slate-200">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-bold text-slate-500 mr-1">Tier Harga:</span>
                    {(['UMUM', 'MITRA', 'GROSIR'] as BengkelPriceTier[]).map(t => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTier(t)}
                        className={`px-3 py-1 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                          tier === t
                            ? 'bg-orange-500 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {t === 'UMUM' ? 'Umum' : t === 'MITRA' ? 'Mitra / Ojol' : 'Grosir'}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={plateNumber}
                      onChange={e => setPlateNumber(e.target.value.toUpperCase())}
                      aria-label="Plat Nomor"
                      className="w-28 px-2.5 py-1 bg-slate-900 text-amber-300 font-mono font-black text-xs rounded-lg text-center tracking-wider"
                    />
                    <select
                      value={selectedMechanic}
                      onChange={e => setSelectedMechanic(e.target.value)}
                      className="text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1"
                    >
                      <option>Mas Budi (Pit 1)</option>
                      <option>Mas Andi (Pit 2)</option>
                      <option>Mas Rudi (Pit 3)</option>
                    </select>
                  </div>
                </div>

                {/* Catalog Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {BENGKEL_SIMULATOR_CATALOG.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleAddItem(item)}
                      className="p-3.5 bg-white hover:bg-orange-50/60 rounded-2xl border border-slate-200 hover:border-orange-300 transition-all text-left group shadow-xs cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-md ${
                            item.type === 'PART'
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-indigo-50 text-indigo-700'
                          }`}
                        >
                          {item.type === 'PART' ? 'SPAREPART' : 'JASA SERVIS'}
                        </span>
                        {item.commissionPct > 0 && (
                          <span className="text-[10px] font-bold text-emerald-700">
                            Komisi {item.commissionPct}%
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-slate-900 group-hover:text-orange-700 leading-snug">
                        {item.name}
                      </div>
                      <div className="text-sm text-orange-600 font-black mt-1">
                        Rp {item.prices[tier].toLocaleString('id-ID')}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-1.5 flex justify-between items-center">
                        <span>{item.type === 'PART' ? `Stok: ${item.stock} pcs` : item.sku}</span>
                        <span className="text-orange-600 font-bold group-hover:underline">+ Tambah</span>
                      </div>
                    </button>
                  ))}
                </div>

                <div className="p-3 bg-orange-50/70 border border-orange-200/80 rounded-xl text-xs text-slate-700 flex items-center justify-between">
                  <span>
                    💡 Coba klik tier <strong>Mitra / Grosir</strong> di atas — seluruh harga di SPK otomatis terhitung ulang dari server!
                  </span>
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="text-slate-500 hover:text-rose-600 flex items-center gap-1 text-[11px] font-bold shrink-0 ml-2 cursor-pointer"
                  >
                    <Trash2 size={13} /> Reset
                  </button>
                </div>
              </div>

              {/* Right SPK Summary */}
              <div className="lg:col-span-5 p-5 bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
                <div>
                  <div className="flex justify-between items-center pb-3 border-b border-slate-100">
                    <div>
                      <div className="text-xs font-black text-slate-900">Draft SPK • {plateNumber}</div>
                      <div className="text-[11px] text-slate-500">{selectedMechanic}</div>
                    </div>
                    <span className="text-[10px] px-2.5 py-1 bg-orange-100 text-orange-800 rounded-full font-black">
                      Tier {tier}
                    </span>
                  </div>

                  <div className="space-y-2.5 py-3 text-xs max-h-[190px] overflow-y-auto">
                    {cart.length === 0 ? (
                      <div className="text-center py-8 text-slate-400">Belum ada sparepart/jasa di SPK</div>
                    ) : (
                      cart.map(({ item, qty }) => (
                        <div key={item.id} className="flex justify-between items-center gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate">{item.name}</div>
                            <div className="text-[10px] text-slate-500">
                              Rp {item.prices[tier].toLocaleString('id-ID')}
                              {item.commissionPct > 0 ? ` • Komisi ${item.commissionPct}%` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleUpdateQty(item.id, -1)}
                              className="w-6 h-6 bg-slate-100 border border-slate-200 rounded-lg flex items-center justify-center hover:bg-slate-200 text-slate-700 cursor-pointer"
                            >
                              <Minus size={11} />
                            </button>
                            <span className="font-black text-xs w-5 text-center">{qty}</span>
                            <button
                              type="button"
                              onClick={() => handleUpdateQty(item.id, 1)}
                              className="w-6 h-6 bg-slate-100 border border-slate-200 rounded-lg flex items-center justify-center hover:bg-slate-200 text-slate-700 cursor-pointer"
                            >
                              <Plus size={11} />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>Subtotal Sparepart ({tier})</span>
                    <span className="font-mono font-semibold">Rp {partsTotal.toLocaleString('id-ID')}</span>
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>Subtotal Jasa Servis</span>
                    <span className="font-mono font-semibold">Rp {servicesTotal.toLocaleString('id-ID')}</span>
                  </div>
                  <div className="flex justify-between text-[11px] text-emerald-700 font-bold">
                    <span>Komisi Mekanik Otomatis</span>
                    <span className="font-mono">Rp {totalCommission.toLocaleString('id-ID')}</span>
                  </div>
                  <div className="flex justify-between text-base font-black text-slate-900 pt-1.5 border-t border-slate-100">
                    <span>Total Tagihan SPK</span>
                    <span className="font-mono text-orange-600">Rp {totalBill.toLocaleString('id-ID')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCheckoutSimulation}
                    disabled={cart.length === 0}
                    className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 shadow-sm active:scale-95 transition-all cursor-pointer"
                  >
                    <MessageCircle size={15} />
                    <span>Simulasi Bayar Lunas &amp; Kirim Nota WA</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: PAPAN ANTREAN PIT MEKANIK */}
          {activeTab === 'stall' && (
            <div className="space-y-4 text-left">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {stalls.map(ticket => {
                  const isPending = ticket.status === 'PENDING';
                  const isProgress = ticket.status === 'IN_PROGRESS';
                  return (
                    <div
                      key={ticket.id}
                      className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
                        isProgress
                          ? 'bg-orange-50/70 border-orange-300 shadow-sm'
                          : isPending
                          ? 'bg-amber-50/60 border-amber-200'
                          : 'bg-emerald-50/70 border-emerald-300'
                      }`}
                    >
                      <div>
                        <div className="flex justify-between items-start mb-2">
                          <div>
                            <span className="text-[11px] font-mono font-black px-2 py-0.5 rounded bg-slate-900 text-amber-300">
                              {ticket.plate}
                            </span>
                            <div className="text-xs font-black text-slate-900 mt-1.5">
                              {ticket.vehicle}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {ticket.id} • {ticket.pit} ({ticket.mechanic})
                            </div>
                          </div>
                          <span className="text-[11px] font-mono font-bold flex items-center gap-1 text-slate-600">
                            <Clock size={12} /> {ticket.elapsed}
                          </span>
                        </div>

                        <div className="text-xs text-slate-700 space-y-1 my-3 py-2.5 border-y border-slate-200/70">
                          {ticket.items.map((it, idx) => (
                            <div key={idx} className="font-semibold">
                              • {it}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between items-center text-xs mb-3">
                          <span className="text-slate-500">{ticket.customer}</span>
                          <span className="font-mono font-black text-slate-900">
                            Rp {ticket.total.toLocaleString('id-ID')}
                          </span>
                        </div>

                        {isPending && (
                          <button
                            type="button"
                            onClick={() => handleAdvanceStall(ticket.id, 'IN_PROGRESS')}
                            className="w-full py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold text-xs rounded-xl transition-all cursor-pointer"
                          >
                            Mulai Kerjakan di Pit →
                          </button>
                        )}
                        {isProgress && (
                          <button
                            type="button"
                            onClick={() => handleAdvanceStall(ticket.id, 'DONE')}
                            className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <MessageCircle size={14} />
                            <span>Selesai &amp; Kirim WA Pelanggan</span>
                          </button>
                        )}
                        {!isPending && !isProgress && (
                          <div className="text-center py-2.5 bg-emerald-100 text-emerald-800 text-xs font-bold rounded-xl flex items-center justify-center gap-1.5">
                            <CheckCircle2 size={14} /> Selesai • WA Notif Terkirim
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="p-3.5 bg-slate-900 text-slate-200 rounded-2xl text-xs flex items-center gap-2.5">
                <Sparkles size={16} className="text-orange-400 shrink-0" />
                <span>
                  Coba klik <strong className="text-white">"Selesai &amp; Kirim WA Pelanggan"</strong> pada Pit 1 — di sistem asli, status berubah real-time di kasir dan pelanggan langsung dapat pesan WhatsApp jemput kendaraan!
                </span>
              </div>
            </div>
          )}

          {/* TAB 3: KOMISI MEKANIK & LABA HPP */}
          {activeTab === 'komisi' && (
            <div className="space-y-4 text-left">
              <div className="p-5 bg-white rounded-2xl border border-slate-200">
                <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
                  <div>
                    <div className="text-sm font-black text-slate-900">
                      Pecahan Laba &amp; Komisi Real-Time (Dari SPK {plateNumber} di Tab 1)
                    </div>
                    <div className="text-xs text-slate-500">
                      Kasir hanya melihat total tagihan Rp {totalBill.toLocaleString('id-ID')} — HPP &amp; Laba Bersih terkunci khusus Owner.
                    </div>
                  </div>
                  <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Margin Bersih Pemilik: {totalBill > 0 ? Math.round((netProfitOwner / totalBill) * 100) : 0}%
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-[11px] font-bold text-slate-500">Omzet SPK ({tier})</div>
                    <div className="text-lg font-black text-slate-900 mt-1 font-mono">
                      Rp {totalBill.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-rose-50/60 border border-rose-200">
                    <div className="text-[11px] font-bold text-rose-700">Modal HPP Sparepart</div>
                    <div className="text-lg font-black text-rose-700 mt-1 font-mono">
                      - Rp {totalHpp.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
                    <div className="text-[11px] font-bold text-amber-800">Komisi {selectedMechanic.split(' ')[1]}</div>
                    <div className="text-lg font-black text-amber-800 mt-1 font-mono">
                      - Rp {totalCommission.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300">
                    <div className="text-[11px] font-bold text-emerald-800">Laba Bersih Bengkel</div>
                    <div className="text-lg font-black text-emerald-700 mt-1 font-mono">
                      Rp {netProfitOwner.toLocaleString('id-ID')}
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-4 bg-orange-50/70 border border-orange-200 rounded-2xl text-xs text-slate-700 flex items-start gap-2.5">
                <ShieldCheck size={16} className="text-orange-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Anti-Overpay &amp; Anti-Double Komisi:</strong> Jika SPK didiskon 100% atau dibayar dobel secara bersamaan, sistem transaksi atomik PostgreSQL memastikan komisi mekanik hanya dihitung tepat 1x sesuai nominal riil.
                </span>
              </div>
            </div>
          )}

          {/* TAB 4: Z-REPORT SHIFT ZERO-VARIANCE */}
          {activeTab === 'zreport' && (
            <div className="space-y-4 text-left">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 bg-white rounded-2xl border border-slate-200">
                  <div className="flex items-center justify-between text-xs text-slate-500 font-bold">
                    <span>Uang Fisik di Laci Kasir</span>
                    <Wallet size={15} className="text-emerald-600" />
                  </div>
                  <div className="text-xl font-black text-slate-900 mt-1.5 font-mono">Rp 2.480.000</div>
                  <div className="text-[11px] text-emerald-600 font-bold mt-1">
                    Selisih Laci: Rp 0 (Zero-Variance)
                  </div>
                </div>
                <div className="p-4 bg-white rounded-2xl border border-slate-200">
                  <div className="text-xs text-slate-500 font-bold">Kas Digital (QRIS &amp; Transfer)</div>
                  <div className="text-xl font-black text-slate-900 mt-1.5 font-mono">Rp 3.120.000</div>
                  <div className="text-[11px] text-indigo-600 font-bold mt-1">
                    Terpisah dari laci tunai kasir
                  </div>
                </div>
                <div className="p-4 bg-white rounded-2xl border border-slate-200">
                  <div className="text-xs text-slate-500 font-bold">Piutang B2B / Fleet Aktif</div>
                  <div className="text-xl font-black text-slate-900 mt-1.5 font-mono">Rp 1.850.000</div>
                  <div className="text-[11px] text-orange-600 font-bold mt-1">
                    Siap ditagih via Invoice A4 + WA
                  </div>
                </div>
              </div>

              <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2.5">
                <ShieldCheck size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Akuntansi Zero-Variance:</strong> Pembayaran QRIS/Transfer tidak pernah tercampur ke laci tunai, transaksi piutang tidak menciptakan kas palsu, dan pencairan komisi mekanik tercatat rapi di buku arus kas.
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

export default BengkelInteractiveSimulator;
