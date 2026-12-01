import React, { useState, useEffect } from 'react';
import { Sparkles, Plus, Trash2, ClipboardList, Layers } from 'lucide-react';
import { toast } from '../../utils/alert';

interface SettingsCafeModifiersAndSOPProps {
  token: string;
  isCafe: boolean;
  businessType: string;
}

export const SettingsCafeModifiersAndSOP: React.FC<SettingsCafeModifiersAndSOPProps> = ({
  token,
  isCafe,
  businessType,
}) => {
  const isBengkel = String(businessType || '').toUpperCase() === 'BENGKEL';
  const [modifiers, setModifiers] = useState<any[]>([]);
  const [ingredients, setIngredients] = useState<any[]>([]);
  const [loadingModifiers, setLoadingModifiers] = useState(false);
  const [cloningModifiers, setCloningModifiers] = useState(false);

  const [newMod, setNewMod] = useState({
    name: '',
    category: 'TOPPING',
    price: 5000,
    emoji: '☕',
    ingredientId: '' as string | number,
    qtyUsed: 15,
    unit: 'gram',
  });

  // SOP Checklist state
  const [sopTab, setSopTab] = useState<'opening' | 'closing'>('opening');
  const [sopTemplates, setSopTemplates] = useState<{ opening: string[]; closing: string[]; stock_check: string[] }>({
    opening: [],
    closing: [],
    stock_check: [],
  });
  const [newSopText, setNewSopText] = useState('');
  const [savingSop, setSavingSop] = useState(false);
  const [cloningSop, setCloningSop] = useState(false);

  const fetchModifiersAndIngredients = async () => {
    if (!token) return;
    setLoadingModifiers(true);
    try {
      const requests: Promise<Response | null>[] = [
        isCafe ? fetch('/api/settings/modifiers', { headers: { Authorization: `Bearer ${token}` } }) : Promise.resolve(null),
        isCafe ? fetch('/api/ingredients', { headers: { Authorization: `Bearer ${token}` } }) : Promise.resolve(null),
        fetch('/api/settings/sop-templates', { headers: { Authorization: `Bearer ${token}` } }),
      ];
      const [modRes, ingRes, sopRes] = await Promise.all(requests);

      if (modRes && modRes.ok) {
        const modData = await modRes.json();
        setModifiers(Array.isArray(modData) ? modData : []);
      }
      if (ingRes && ingRes.ok) {
        const ingData = await ingRes.json();
        setIngredients(Array.isArray(ingData) ? ingData : []);
      }
      if (sopRes && sopRes.ok) {
        const sopData = await sopRes.json();
        if (sopData?.templates) {
          setSopTemplates({
            opening: Array.isArray(sopData.templates.opening) ? sopData.templates.opening : [],
            closing: Array.isArray(sopData.templates.closing) ? sopData.templates.closing : [],
            stock_check: Array.isArray(sopData.templates.stock_check) ? sopData.templates.stock_check : [],
          });
        }
      }
    } catch (err) {
      console.error('Failed to load modifiers/SOP settings:', err);
    } finally {
      setLoadingModifiers(false);
    }
  };

  useEffect(() => {
    fetchModifiersAndIngredients();
  }, [token]);

  const handleCreateModifier = async () => {
    if (!newMod.name.trim()) {
      return toast('Nama modifier/topping wajib diisi', 'warning');
    }
    try {
      const res = await fetch('/api/settings/modifiers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newMod.name.trim(),
          category: newMod.category,
          price: Number(newMod.price) || 0,
          emoji: newMod.emoji || '☕',
          ingredientId: newMod.ingredientId ? Number(newMod.ingredientId) : null,
          qtyUsed: Number(newMod.qtyUsed) || 0,
          unit: newMod.unit || 'gram',
          isActive: true,
        }),
      });
      if (res.ok) {
        const created = await res.json();
        setModifiers(prev => [...prev, created]);
        setNewMod({
          name: '',
          category: 'TOPPING',
          price: 5000,
          emoji: '☕',
          ingredientId: '',
          qtyUsed: 15,
          unit: 'gram',
        });
        toast('Modifier minuman berhasil ditambahkan!', 'success');
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menambah modifier', 'error');
      }
    } catch (e) {
      toast('Gagal menghubungi server', 'error');
    }
  };

  const handleToggleModifierActive = async (mod: any) => {
    try {
      const res = await fetch(`/api/settings/modifiers/${mod.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: !mod.isActive }),
      });
      if (res.ok) {
        const updated = await res.json();
        setModifiers(prev => prev.map(m => (m.id === mod.id ? updated : m)));
        toast(`Modifier "${mod.name}" ${updated.isActive ? 'diaktifkan' : 'dinonaktifkan'}`, 'info');
      }
    } catch (e) {
      toast('Gagal memperbarui status modifier', 'error');
    }
  };

  const handleUpdateModifierIngredient = async (mod: any, ingredientId: string, qtyUsed: number) => {
    try {
      const selectedIng = ingredients.find(i => i.id === Number(ingredientId));
      const res = await fetch(`/api/settings/modifiers/${mod.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ingredientId: ingredientId ? Number(ingredientId) : null,
          qtyUsed: Number(qtyUsed) || 0,
          unit: selectedIng?.unit || mod.unit || 'gram',
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        setModifiers(prev => prev.map(m => (m.id === mod.id ? updated : m)));
        toast(`Relasi bahan baku "${mod.name}" diperbarui!`, 'success');
      }
    } catch (e) {
      toast('Gagal memperbarui relasi bahan baku', 'error');
    }
  };

  const handleDeleteModifier = async (id: number) => {
    try {
      const res = await fetch(`/api/settings/modifiers/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setModifiers(prev => prev.filter(m => m.id !== id));
        toast('Modifier berhasil dihapus', 'info');
      }
    } catch (e) {
      toast('Gagal menghapus modifier', 'error');
    }
  };

  const handleCloneModifierPreset = async () => {
    setCloningModifiers(true);
    try {
      const res = await fetch('/api/settings/modifiers/clone-preset', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setModifiers(Array.isArray(data.modifiers) ? data.modifiers : []);
        toast(`Berhasil memuat ${data.clonedCount || 0} template modifier minuman!`, 'success');
      }
    } catch (e) {
      toast('Gagal memuat template modifier', 'error');
    } finally {
      setCloningModifiers(false);
    }
  };

  const handleSaveSopTemplates = async (updatedTemplates = sopTemplates) => {
    setSavingSop(true);
    try {
      const res = await fetch('/api/settings/sop-templates', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(updatedTemplates),
      });
      if (res.ok) {
        const data = await res.json();
        setSopTemplates(data.templates);
        toast('Konfigurasi Checklist SOP berhasil disimpan!', 'success');
      }
    } catch (e) {
      toast('Gagal menyimpan Checklist SOP', 'error');
    } finally {
      setSavingSop(false);
    }
  };

  const handleAddSopItem = () => {
    if (!newSopText.trim()) return;
    const updated = {
      ...sopTemplates,
      [sopTab]: [...(sopTemplates[sopTab] || []), newSopText.trim()],
    };
    setSopTemplates(updated);
    setNewSopText('');
    handleSaveSopTemplates(updated);
  };

  const handleDeleteSopItem = (idx: number) => {
    const updated = {
      ...sopTemplates,
      [sopTab]: (sopTemplates[sopTab] || []).filter((_, i) => i !== idx),
    };
    setSopTemplates(updated);
    handleSaveSopTemplates(updated);
  };

  const handleCloneSopPreset = async () => {
    setCloningSop(true);
    try {
      const res = await fetch('/api/settings/sop-templates/clone-preset', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.templates) {
          setSopTemplates(data.templates);
        }
        toast('Preset Checklist SOP berhasil dimuat!', 'success');
      }
    } catch (e) {
      toast('Gagal memuat preset SOP', 'error');
    } finally {
      setCloningSop(false);
    }
  };

  return (
    <div className="space-y-6 mt-6">
      {/* 1. Katalog Modifier & Topping Minuman (Khusus Kafe) */}
      {isCafe && (
        <div className="p-5 rounded-2xl border border-indigo-200/80 bg-white shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center font-bold">
                <Layers size={18} />
              </div>
              <div>
                <h4 className="font-black text-sm text-slate-800">Katalog Modifier &amp; Topping Minuman (BOM)</h4>
                <p className="text-[11px] text-slate-500">
                  Atur daftar topping/add-on berbayar dan hubungkan langsung ke ID Bahan Baku untuk pemotongan stok akurat.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCloneModifierPreset}
              disabled={cloningModifiers}
              className="px-3 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-bold text-xs flex items-center gap-1.5 transition-all"
            >
              <Sparkles size={13} />
              <span>{cloningModifiers ? 'Memuat...' : 'Muat Template Default Modifier'}</span>
            </button>
          </div>

          {loadingModifiers ? (
            <div className="text-xs text-slate-400 py-4 text-center">Memuat daftar modifier...</div>
          ) : modifiers.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center space-y-1.5">
              <p className="text-xs font-bold text-slate-700">Belum Ada Modifier / Topping Dikonfigurasi</p>
              <p className="text-[11px] text-slate-500">
                Tambahkan modifier baru di bawah atau klik &ldquo;Muat Template Default Modifier&rdquo; untuk memulai.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {modifiers.map(mod => (
                <div
                  key={mod.id}
                  className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    mod.isActive ? 'bg-slate-50/70 border-slate-200' : 'bg-slate-100/60 border-slate-200 opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="text-xl p-1.5 bg-white rounded-xl border border-slate-200/70">{mod.emoji || '☕'}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-black text-slate-800">{mod.name}</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-100 text-purple-800">
                          +Rp {Number(mod.price || 0).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        Kategori: {mod.category} &bull; Pemakaian: {mod.qtyUsed || 0} {mod.unit || 'gram'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white font-semibold text-slate-700"
                      value={mod.ingredientId || ''}
                      onChange={e => handleUpdateModifierIngredient(mod, e.target.value, mod.qtyUsed || 15)}
                      title="Hubungkan ke Bahan Baku (ID Eksplisit)"
                    >
                      <option value="">-- Tanpa Potong Bahan --</option>
                      {ingredients.map(ing => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} ({ing.unit})
                        </option>
                      ))}
                    </select>

                    <input
                      type="number"
                      className="w-20 text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white font-bold text-slate-800"
                      value={mod.qtyUsed || 0}
                      min={0}
                      onChange={e => {
                        const val = Number(e.target.value);
                        setModifiers(prev => prev.map(m => (m.id === mod.id ? { ...m, qtyUsed: val } : m)));
                      }}
                      onBlur={e => handleUpdateModifierIngredient(mod, String(mod.ingredientId || ''), Number(e.target.value))}
                      title="Jumlah pemakaian bahan per porsi"
                    />

                    <button
                      type="button"
                      onClick={() => handleToggleModifierActive(mod)}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${
                        mod.isActive
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-200 text-slate-600 border-slate-300'
                      }`}
                    >
                      {mod.isActive ? 'Aktif' : 'Nonaktif'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteModifier(mod.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                      title="Hapus Modifier"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Form Tambah Modifier Baru */}
          <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end">
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Nama Modifier / Topping</label>
              <input
                type="text"
                className="form-control text-xs"
                placeholder="Misal: Extra Espresso Shot"
                value={newMod.name}
                onChange={e => setNewMod({ ...newMod, name: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Harga (+Rp)</label>
              <input
                type="number"
                className="form-control text-xs"
                value={newMod.price}
                min={0}
                onChange={e => setNewMod({ ...newMod, price: Number(e.target.value) })}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Relasi Bahan Baku (BOM)</label>
              <select
                className="form-control text-xs"
                value={newMod.ingredientId}
                onChange={e => {
                  const ing = ingredients.find(i => i.id === Number(e.target.value));
                  setNewMod({
                    ...newMod,
                    ingredientId: e.target.value,
                    unit: ing?.unit || newMod.unit,
                  });
                }}
              >
                <option value="">-- Pilih Bahan Baku --</option>
                {ingredients.map(ing => (
                  <option key={ing.id} value={ing.id}>
                    {ing.name} ({ing.unit})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-1.5">
              <div className="flex-1">
                <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Takaran</label>
                <input
                  type="number"
                  className="form-control text-xs"
                  value={newMod.qtyUsed}
                  min={0}
                  onChange={e => setNewMod({ ...newMod, qtyUsed: Number(e.target.value) })}
                />
              </div>
              <button
                type="button"
                onClick={handleCreateModifier}
                className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center justify-center shrink-0"
                title="Tambah Modifier"
              >
                <Plus size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Konfigurasi Checklist SOP Operasional (Opening & Closing) per Tenant */}
      <div className="p-5 rounded-2xl border border-slate-200 bg-white shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
              <ClipboardList size={18} />
            </div>
            <div>
              <h4 className="font-black text-sm text-slate-800">Checklist SOP Operasional Harian (Opening &amp; Closing)</h4>
              <p className="text-[11px] text-slate-500">
                Daftar tugas standar yang wajib dicentang {isBengkel ? 'mekanik & staf bengkel' : isCafe ? 'staf/barista' : 'staf'} pada aplikasi Staff PWA saat buka dan tutup shift.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloneSopPreset}
            disabled={cloningSop}
            className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition-all"
          >
            <Sparkles size={13} />
            <span>{cloningSop ? 'Memuat...' : 'Muat Preset Awal SOP'}</span>
          </button>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSopTab('opening')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
              sopTab === 'opening' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            SOP Opening ({sopTemplates.opening?.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setSopTab('closing')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
              sopTab === 'closing' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            SOP Closing ({sopTemplates.closing?.length || 0})
          </button>
        </div>

        <div className="space-y-2">
          {(sopTemplates[sopTab] || []).length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-center text-xs text-slate-400">
              Belum ada item SOP pada kategori ini. Tambahkan item di bawah atau klik &ldquo;Muat Preset Awal SOP&rdquo;.
            </div>
          ) : (
            (sopTemplates[sopTab] || []).map((item, idx) => (
              <div
                key={`${sopTab}-${idx}`}
                className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2 text-xs"
              >
                <span className="font-semibold text-slate-700">
                  {idx + 1}. {item}
                </span>
                <button
                  type="button"
                  onClick={() => handleDeleteSopItem(idx)}
                  className="text-slate-400 hover:text-rose-600 p-1 rounded-lg"
                  title="Hapus item SOP"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="flex gap-2 pt-2">
          <input
            type="text"
            className="form-control text-xs flex-1"
            placeholder={`Tambah poin SOP ${sopTab === 'opening' ? 'Opening' : 'Closing'} baru...`}
            value={newSopText}
            onChange={e => setNewSopText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddSopItem();
              }
            }}
          />
          <button
            type="button"
            onClick={handleAddSopItem}
            disabled={savingSop}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0"
          >
            <Plus size={14} />
            <span>Tambah SOP</span>
          </button>
        </div>
      </div>
    </div>
  );
};
