import React, { useState, useEffect, useContext } from 'react';
import {
  FileSignature,
  Printer,
  MessageCircle,
  Ban,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Plus,
  Trash2,
  Save,
  RotateCcw,
  Eye,
  X
} from 'lucide-react';
import { POSContext } from '../../context/POSContext';
import { toast, confirmAlert } from '../../utils/alert';
import { safeOpenExternalUrl } from '../../utils/htmlSanitizer';
import { generateEmployeeContractSopPDF, type HrSopItem } from '../../utils/hrDocumentPdf';

interface HrDocumentsTabProps {
  mode: 'archive' | 'templates';
  canManage: boolean;
  onRefreshTrigger?: number;
}

export const HrDocumentsTab: React.FC<HrDocumentsTabProps> = ({ mode, canManage, onRefreshTrigger }) => {
  const posContext = useContext(POSContext);
  const [docs, setDocs] = useState<any[]>([]);
  const [summary, setSummary] = useState({ total: 0, signed: 0, pendingSign: 0, expiringSoonCount: 0 });
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [previewDoc, setPreviewDoc] = useState<any>(null);

  // Template Master Editor state
  const [templates, setTemplates] = useState<any[]>([]);
  const [editingTpl, setEditingTpl] = useState<any>(null);
  const [savingTpl, setSavingTpl] = useState(false);

  const fetchArchive = async () => {
    setLoading(true);
    try {
      const qs = statusFilter !== 'ALL' ? `?status=${statusFilter}` : '';
      const res = await fetch(`/api/hr-documents/documents${qs}`, {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setDocs(data.documents || []);
        if (data.summary) setSummary(data.summary);
      }
    } catch {
      toast('Gagal memuat arsip Kontrak & SOP', 'error');
    } finally {
      setLoading(false);
    }
  };

  const fetchTemplates = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/hr-documents/templates', {
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const list = await res.json();
        setTemplates(list || []);
        if (list?.length > 0 && !editingTpl) {
          setEditingTpl({ ...list[0], sopChecklist: list[0].sopChecklist || [] });
        }
      }
    } catch {
      toast('Gagal memuat template Kontrak & SOP', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!posContext?.token) return;
    if (mode === 'archive') fetchArchive();
    else fetchTemplates();
  }, [mode, statusFilter, posContext?.token, onRefreshTrigger]);

  const handleDownloadPdf = async (doc: any) => {
    await generateEmployeeContractSopPDF(doc, {
      storeName: posContext?.settings?.storeName,
      address: posContext?.settings?.address,
      phone: posContext?.settings?.phone,
      logoUrl: posContext?.settings?.logoUrl,
      ownerName: posContext?.user?.name
    });
    toast(`PDF ${doc.docNumber} berhasil diunduh`, 'success');
  };

  const handleSendWa = async (doc: any) => {
    try {
      const res = await fetch(`/api/hr-documents/documents/${doc.id}/send-wa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ phone: doc.employeePhone || '' })
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || 'Gagal mengirim tautan WA', 'error');
        return;
      }
      if (data.gatewaySent) {
        toast('✅ Tautan E-Sign terkirim otomatis via WhatsApp Gateway!', 'success');
      } else {
        navigator.clipboard?.writeText(data.signUrl).catch(() => {});
        toast('Link E-Sign disalin & membuka WhatsApp...', 'info');
        safeOpenExternalUrl(data.waLink);
      }
      fetchArchive();
    } catch {
      toast('Gagal mengirim link WA', 'error');
    }
  };

  const handleRevoke = async (doc: any) => {
    const confirm = await confirmAlert(
      'Cabut Dokumen?',
      `Dokumen ${doc.docNumber} milik ${doc.employeeName} akan dibatalkan dan tautan tanda tangannya dinonaktifkan.`
    );
    if (!confirm.isConfirmed) return;
    try {
      const res = await fetch(`/api/hr-documents/documents/${doc.id}/revoke`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ reason: 'Dicabut oleh Manajemen' })
      });
      if (res.ok) {
        toast(`Dokumen ${doc.docNumber} dicabut.`, 'success');
        fetchArchive();
      } else {
        const d = await res.json();
        toast(d.error || 'Gagal mencabut dokumen', 'error');
      }
    } catch {
      toast('Terjadi kendala saat mencabut dokumen', 'error');
    }
  };

  const handleSaveTemplate = async () => {
    if (!editingTpl) return;
    setSavingTpl(true);
    try {
      const isNew = !editingTpl.id;
      const url = isNew ? '/api/hr-documents/templates' : `/api/hr-documents/templates/${editingTpl.id}`;
      const res = await fetch(url, {
        method: isNew ? 'POST' : 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({
          name: editingTpl.name,
          roleCode: editingTpl.roleCode,
          defaultWorkHours: editingTpl.defaultWorkHours,
          contractBody: editingTpl.contractBody,
          sopChecklist: editingTpl.sopChecklist
        })
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || 'Gagal menyimpan template', 'error');
        return;
      }
      toast('Template Kontrak & SOP berhasil disimpan!', 'success');
      setEditingTpl(data);
      fetchTemplates();
    } catch {
      toast('Gagal menghubungi server', 'error');
    } finally {
      setSavingTpl(false);
    }
  };

  const handleResetDefaults = async () => {
    const c = await confirmAlert('Reset Template Default?', 'Template bawaan industri akan dipulihkan ke versi standar.');
    if (!c.isConfirmed) return;
    try {
      const res = await fetch('/api/hr-documents/templates/reset-defaults', {
        method: 'POST',
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        const d = await res.json();
        setTemplates(d.templates || []);
        if (d.templates?.[0]) setEditingTpl(d.templates[0]);
        toast('Template bawaan berhasil dipulihkan!', 'success');
      }
    } catch {
      toast('Gagal mereset template', 'error');
    }
  };

  const renderStatusBadge = (doc: any) => {
    const isExpiring =
      doc.status === 'SIGNED' &&
      doc.endDate &&
      new Date(doc.endDate).getTime() - Date.now() <= 14 * 86400000 &&
      new Date(doc.endDate).getTime() >= Date.now();

    if (doc.status === 'SIGNED') {
      return (
        <div className="flex flex-wrap items-center gap-1">
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
            <CheckCircle2 size={12} /> Disetujui &amp; TTD
          </span>
          {isExpiring && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
              <AlertTriangle size={11} /> Habis &le;14 Hari
            </span>
          )}
        </div>
      );
    }
    if (doc.status === 'SENT') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
          <Clock size={12} /> Menunggu TTD Karyawan
        </span>
      );
    }
    if (doc.status === 'REVOKED') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-200">
          <Ban size={12} /> Dicabut
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
        Draft (Siap Cetak / Kirim WA)
      </span>
    );
  };

  if (mode === 'archive') {
    return (
      <div className="space-y-4">
        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-4 bg-white rounded-2xl border border-slate-200">
            <div className="text-[11px] font-bold text-slate-500">Total Dokumen Terbit</div>
            <div className="text-xl font-black text-slate-900 mt-0.5">{summary.total}</div>
          </div>
          <div className="p-4 bg-emerald-50/70 rounded-2xl border border-emerald-200">
            <div className="text-[11px] font-bold text-emerald-700">Aktif &amp; Sudah TTD</div>
            <div className="text-xl font-black text-emerald-800 mt-0.5">{summary.signed}</div>
          </div>
          <div className="p-4 bg-amber-50/70 rounded-2xl border border-amber-200">
            <div className="text-[11px] font-bold text-amber-800">Draft / Menunggu TTD</div>
            <div className="text-xl font-black text-amber-800 mt-0.5">{summary.pendingSign}</div>
          </div>
          <div className="p-4 bg-orange-50/70 rounded-2xl border border-orange-200">
            <div className="text-[11px] font-bold text-orange-800">Kontrak Habis &le;14 Hari</div>
            <div className="text-xl font-black text-orange-800 mt-0.5">{summary.expiringSoonCount}</div>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {[
            { key: 'ALL', label: 'Semua' },
            { key: 'SIGNED', label: 'Sudah TTD' },
            { key: 'SENT', label: 'Menunggu TTD' },
            { key: 'DRAFT', label: 'Draft' },
            { key: 'REVOKED', label: 'Dicabut' }
          ].map(f => (
            <button
              key={f.key}
              type="button"
              onClick={() => setStatusFilter(f.key)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                statusFilter === f.key
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Table */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          {loading ? (
            <div className="p-10 text-center text-xs text-slate-500">Memuat arsip dokumen HR...</div>
          ) : docs.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <FileSignature size={34} className="mx-auto text-slate-300" />
              <div className="text-sm font-bold text-slate-700">Belum ada Kontrak Kerja &amp; SOP diterbitkan</div>
              <p className="text-xs text-slate-500">
                Klik tombol ikon <strong>Kontrak &amp; SOP</strong> pada baris karyawan di tab Daftar Karyawan untuk menerbitkan dokumen resmi.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">No. Dokumen &amp; Judul</th>
                    <th className="px-4 py-3">Karyawan &amp; Jabatan</th>
                    <th className="px-4 py-3">Masa Berlaku</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {docs.map(doc => (
                    <tr key={doc.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-mono font-black text-slate-900">{doc.docNumber}</div>
                        <div className="text-[11px] text-slate-500">{doc.title}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">{doc.employeeName}</div>
                        <div className="text-[11px] text-slate-500">
                          {doc.roleTitle} • {doc.contractKind}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        <div>{new Date(doc.startDate).toLocaleDateString('id-ID')}</div>
                        <div className="text-[11px] text-slate-400">
                          s/d {doc.endDate ? new Date(doc.endDate).toLocaleDateString('id-ID') : 'Tetap'}
                        </div>
                      </td>
                      <td className="px-4 py-3">{renderStatusBadge(doc)}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewDoc(doc)}
                            title="Lihat Isi"
                            className="p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                          >
                            <Eye size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(doc)}
                            title="Unduh PDF A4"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Printer size={13} /> PDF
                          </button>
                          {canManage && doc.status !== 'SIGNED' && doc.status !== 'REVOKED' && (
                            <button
                              type="button"
                              onClick={() => handleSendWa(doc)}
                              title="Kirim Link E-Sign via WA"
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <MessageCircle size={13} /> WA TTD
                            </button>
                          )}
                          {canManage && doc.status !== 'REVOKED' && (
                            <button
                              type="button"
                              onClick={() => handleRevoke(doc)}
                              title="Cabut Dokumen"
                              className="p-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer"
                            >
                              <Ban size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Preview Modal */}
        {previewDoc && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
            <div className="bg-white rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden my-6">
              <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
                <div>
                  <div className="text-xs font-mono text-orange-400">{previewDoc.docNumber}</div>
                  <div className="text-sm font-black">{previewDoc.title}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="p-5 max-h-[70vh] overflow-y-auto space-y-4 text-xs">
                <pre className="whitespace-pre-wrap font-sans text-slate-700 leading-relaxed bg-slate-50 p-4 rounded-2xl border border-slate-200">
                  {previewDoc.renderedContractBody}
                </pre>
                {previewDoc.signatureDataUrl && (
                  <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-emerald-900">Tanda Tangan Digital Terverifikasi</div>
                      <div className="text-[11px] text-emerald-700">
                        {previewDoc.signerNameConfirmed} • {new Date(previewDoc.signedAt).toLocaleString('id-ID')}
                      </div>
                    </div>
                    <img
                      src={previewDoc.signatureDataUrl}
                      alt="Tanda tangan karyawan"
                      className="h-14 bg-white rounded-lg border border-emerald-200 px-2"
                    />
                  </div>
                )}
              </div>
              <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(previewDoc)}
                  className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer size={14} /> Unduh PDF A4
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="px-4 py-2 rounded-xl bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ─── TEMPLATE MASTER EDITOR TAB ─────────────────────────────────────────
  const sopItems: HrSopItem[] = editingTpl?.sopChecklist || [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
      {/* Left Template List */}
      <div className="lg:col-span-4 space-y-2.5">
        <div className="flex items-center justify-between mb-1">
          <span className="font-black text-slate-800 text-sm">Template Jabatan</span>
          {canManage && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setEditingTpl({
                    id: null,
                    name: 'Template Kontrak & SOP Baru',
                    roleCode: 'GENERAL',
                    defaultWorkHours: 'Senin – Sabtu, 08:00 – 17:00 WIB',
                    contractBody: templates[0]?.contractBody || '',
                    sopChecklist: [
                      {
                        id: `sop-${Date.now()}`,
                        category: 'Operasional',
                        title: 'Disiplin & Tanggung Jawab Kerja',
                        detail: 'Wajib mematuhi jadwal kerja dan mencatat seluruh aktivitas ke sistem.',
                        required: true
                      }
                    ]
                  })
                }
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 text-white font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus size={12} /> Baru
              </button>
              <button
                type="button"
                onClick={handleResetDefaults}
                title="Reset ke bawaan"
                className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <RotateCcw size={13} />
              </button>
            </div>
          )}
        </div>

        {templates.map(tpl => {
          const isSelected = editingTpl?.id === tpl.id;
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setEditingTpl({ ...tpl, sopChecklist: tpl.sopChecklist || [] })}
              className={`w-full p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                isSelected
                  ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                  : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-800'
              }`}
            >
              <div className="font-extrabold">{tpl.name}</div>
              <div className={`text-[11px] mt-1 ${isSelected ? 'text-orange-300' : 'text-slate-500'}`}>
                Role: {tpl.roleCode} • {(tpl.sopChecklist || []).length} Poin SOP
              </div>
            </button>
          );
        })}
      </div>

      {/* Right Template Form */}
      <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        {!editingTpl ? (
          <div className="py-12 text-center text-slate-400">Pilih template di sebelah kiri untuk mengedit.</div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="font-bold text-slate-700 block mb-1">Nama Template</label>
                <input
                  type="text"
                  disabled={!canManage}
                  value={editingTpl.name || ''}
                  onChange={e => setEditingTpl({ ...editingTpl, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">Kode Jabatan</label>
                <input
                  type="text"
                  disabled={!canManage}
                  value={editingTpl.roleCode || ''}
                  onChange={e => setEditingTpl({ ...editingTpl, roleCode: e.target.value.toUpperCase() })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">Jadwal Kerja Default</label>
              <input
                type="text"
                disabled={!canManage}
                value={editingTpl.defaultWorkHours || ''}
                onChange={e => setEditingTpl({ ...editingTpl, defaultWorkHours: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>

            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="font-bold text-slate-700">Isi Pasal Kontrak Kerja</label>
                <span className="text-[10px] text-slate-400 font-mono">
                  Variabel: {'{{storeName}} {{employeeName}} {{roleTitle}} {{baseSalaryLabel}} {{commissionScheme}}'}
                </span>
              </div>
              <textarea
                rows={10}
                disabled={!canManage}
                value={editingTpl.contractBody || ''}
                onChange={e => setEditingTpl({ ...editingTpl, contractBody: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-[11px] leading-relaxed"
              />
            </div>

            {/* SOP Checklist Editor */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="font-black text-slate-800">Daftar Poin SOP Wajib ({sopItems.length})</span>
                {canManage && (
                  <button
                    type="button"
                    onClick={() =>
                      setEditingTpl({
                        ...editingTpl,
                        sopChecklist: [
                          ...sopItems,
                          {
                            id: `sop-${Date.now()}`,
                            category: 'Operasional',
                            title: '',
                            detail: '',
                            required: true
                          }
                        ]
                      })
                    }
                    className="px-3 py-1.5 rounded-lg bg-orange-50 text-orange-700 border border-orange-200 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus size={12} /> Tambah Poin SOP
                  </button>
                )}
              </div>

              {sopItems.map((item, idx) => (
                <div key={item.id} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      disabled={!canManage}
                      value={item.category}
                      onChange={e => {
                        const next = [...sopItems];
                        next[idx] = { ...item, category: e.target.value };
                        setEditingTpl({ ...editingTpl, sopChecklist: next });
                      }}
                      placeholder="Kategori"
                      className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                    />
                    <input
                      type="text"
                      disabled={!canManage}
                      value={item.title}
                      onChange={e => {
                        const next = [...sopItems];
                        next[idx] = { ...item, title: e.target.value };
                        setEditingTpl({ ...editingTpl, sopChecklist: next });
                      }}
                      placeholder="Judul poin SOP"
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                    />
                    {canManage && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingTpl({
                            ...editingTpl,
                            sopChecklist: sopItems.filter((_, i) => i !== idx)
                          })
                        }
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={2}
                    disabled={!canManage}
                    value={item.detail}
                    onChange={e => {
                      const next = [...sopItems];
                      next[idx] = { ...item, detail: e.target.value };
                      setEditingTpl({ ...editingTpl, sopChecklist: next });
                    }}
                    placeholder="Penjelasan aturan / prosedur kerja..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px]"
                  />
                </div>
              ))}
            </div>

            {canManage && (
              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={savingTpl}
                  onClick={handleSaveTemplate}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Save size={14} />
                  <span>{savingTpl ? 'Menyimpan...' : 'Simpan Perubahan Template'}</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default HrDocumentsTab;
