import React, { useState, useEffect, useContext } from 'react';
import {
  X,
  FileSignature,
  CheckCircle2,
  Printer,
  MessageCircle,
  Copy,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  RefreshCw
} from 'lucide-react';
import { POSContext } from '../../context/POSContext';
import { toast } from '../../utils/alert';
import { safeOpenExternalUrl } from '../../utils/htmlSanitizer';
import { generateEmployeeContractSopPDF, type HrSopItem } from '../../utils/hrDocumentPdf';

interface IssueContractModalProps {
  isOpen: boolean;
  onClose: () => void;
  employee: {
    id: number;
    name: string;
    role: string;
    employmentType?: string;
    phone?: string;
  } | null;
  onIssued?: () => void;
}

export const IssueContractModal: React.FC<IssueContractModalProps> = ({
  isOpen,
  onClose,
  employee,
  onIssued
}) => {
  const posContext = useContext(POSContext);
  const [step, setStep] = useState<'form' | 'preview' | 'done'>('form');
  const [templates, setTemplates] = useState<any[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sendingWa, setSendingWa] = useState(false);
  const [issuedDoc, setIssuedDoc] = useState<any>(null);
  const [waResult, setWaResult] = useState<{ signUrl: string; waLink: string; gatewaySent: boolean } | null>(null);

  const [form, setForm] = useState({
    templateId: '',
    contractKind: 'PKWT',
    title: '',
    roleTitle: '',
    employeeNik: '',
    employeePhone: '',
    employeeAddress: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    baseSalary: '',
    mealAllowance: '',
    workHours: 'Senin – Sabtu, 08:00 – 17:00 WIB',
    commissionSnapshot: ''
  });

  useEffect(() => {
    if (!isOpen || !posContext?.token || !employee) return;
    setStep('form');
    setIssuedDoc(null);
    setWaResult(null);

    const loadTemplates = async () => {
      setLoadingTemplates(true);
      try {
        const res = await fetch('/api/hr-documents/templates', {
          headers: { Authorization: `Bearer ${posContext.token}` }
        });
        if (res.ok) {
          const list = await res.json();
          setTemplates(Array.isArray(list) ? list : []);
          const roleUpper = String(employee.role || '').toUpperCase();
          const matched =
            list.find((t: any) => t.roleCode === roleUpper) ||
            list.find((t: any) => t.roleCode === 'CASHIER') ||
            list[0];

          const defaultEnd = new Date();
          defaultEnd.setMonth(defaultEnd.getMonth() + 6);

          setForm({
            templateId: matched?.id || '',
            contractKind:
              employee.employmentType === 'DAILY_WORKER'
                ? 'DAILY_WORKER'
                : employee.employmentType === 'PART_TIME'
                ? 'PROBATION'
                : 'PKWT',
            title: matched?.name || `Kontrak Kerja & SOP — ${employee.name}`,
            roleTitle: employee.role || 'Karyawan',
            employeeNik: '',
            employeePhone: employee.phone || '',
            employeeAddress: '',
            startDate: new Date().toISOString().slice(0, 10),
            endDate: defaultEnd.toISOString().slice(0, 10),
            baseSalary: '',
            mealAllowance: '',
            workHours: matched?.defaultWorkHours || 'Senin – Sabtu, 08:00 – 17:00 WIB',
            commissionSnapshot: ''
          });
        }
      } catch {
        toast('Gagal memuat template kontrak & SOP', 'error');
      } finally {
        setLoadingTemplates(false);
      }
    };
    loadTemplates();
  }, [isOpen, posContext?.token, employee]);

  if (!isOpen || !employee) return null;

  const selectedTemplate = templates.find(t => t.id === form.templateId) || templates[0];
  const sopList: HrSopItem[] = selectedTemplate?.sopChecklist || [];

  const handleSelectTemplate = (tplId: string) => {
    const tpl = templates.find(t => t.id === tplId);
    setForm(prev => ({
      ...prev,
      templateId: tplId,
      title: tpl?.name || prev.title,
      workHours: tpl?.defaultWorkHours || prev.workHours
    }));
  };

  const handleIssueDocument = async () => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/hr-documents/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({
          userId: employee.id,
          templateId: form.templateId || undefined,
          contractKind: form.contractKind,
          title: form.title,
          roleTitle: form.roleTitle,
          employeeNik: form.employeeNik || undefined,
          employeePhone: form.employeePhone || undefined,
          employeeAddress: form.employeeAddress || undefined,
          startDate: form.startDate,
          endDate: form.endDate || undefined,
          baseSalary: Number(form.baseSalary || 0),
          mealAllowance: Number(form.mealAllowance || 0),
          workHours: form.workHours,
          commissionSnapshot: form.commissionSnapshot.trim() || undefined
        })
      });

      const data = await res.json();
      if (!res.ok) {
        toast(data.error || 'Gagal menerbitkan Kontrak Kerja & SOP', 'error');
        return;
      }

      setIssuedDoc(data);
      setStep('done');
      toast(`Kontrak ${data.docNumber} berhasil diterbitkan!`, 'success');
      if (onIssued) onIssued();
    } catch {
      toast('Gagal menghubungi server saat menerbitkan kontrak', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!issuedDoc) return;
    await generateEmployeeContractSopPDF(issuedDoc, {
      storeName: posContext?.settings?.storeName,
      address: posContext?.settings?.address,
      phone: posContext?.settings?.phone,
      logoUrl: posContext?.settings?.logoUrl,
      ownerName: posContext?.user?.name
    });
    toast('PDF A4 Kontrak & SOP berhasil diunduh', 'success');
  };

  const handleSendWaSignLink = async () => {
    if (!issuedDoc) return;
    setSendingWa(true);
    try {
      const res = await fetch(`/api/hr-documents/documents/${issuedDoc.id}/send-wa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${posContext?.token}`
        },
        body: JSON.stringify({ phone: form.employeePhone || issuedDoc.employeePhone || '' })
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || 'Gagal membuat tautan WhatsApp E-Sign', 'error');
        return;
      }
      setWaResult({ signUrl: data.signUrl, waLink: data.waLink, gatewaySent: !!data.gatewaySent });
      setIssuedDoc((prev: any) => (prev ? { ...prev, status: 'SENT' } : prev));
      if (onIssued) onIssued();

      if (data.gatewaySent) {
        toast('✅ Link tanda tangan digital terkirim otomatis via WhatsApp Gateway!', 'success');
      } else {
        toast('Link E-Sign siap! Membuka WhatsApp Web / HP...', 'info');
        safeOpenExternalUrl(data.waLink);
      }
    } catch {
      toast('Gagal menghubungi server saat mengirim WA', 'error');
    } finally {
      setSendingWa(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-2xl overflow-hidden my-6">
        {/* Header */}
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-orange-500/20 border border-orange-400/40 flex items-center justify-center text-orange-400">
              <FileSignature size={20} />
            </div>
            <div>
              <h3 className="text-base font-black">Terbitkan Kontrak Kerja &amp; SOP Karyawan</h3>
              <p className="text-xs text-slate-300">
                Karyawan: <strong>{employee.name}</strong> ({employee.role})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 max-h-[78vh] overflow-y-auto">
          {loadingTemplates ? (
            <div className="py-12 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
              <RefreshCw size={22} className="animate-spin text-orange-500" />
              <span>Memuat template Kontrak &amp; SOP...</span>
            </div>
          ) : step === 'form' ? (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Template Kontrak &amp; SOP</label>
                  <select
                    value={form.templateId}
                    onChange={e => handleSelectTemplate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white font-semibold"
                  >
                    {templates.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.roleCode})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Jenis Perjanjian</label>
                  <select
                    value={form.contractKind}
                    onChange={e => setForm({ ...form, contractKind: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white font-semibold"
                  >
                    <option value="PKWT">PKWT (Kontrak Waktu Tertentu)</option>
                    <option value="PROBATION">Masa Percobaan (Probation 3 Bln)</option>
                    <option value="FULL_TIME">Karyawan Tetap (PKWTT)</option>
                    <option value="DAILY_WORKER">Harian Lepas (Daily Worker)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Jabatan di Surat</label>
                  <input
                    type="text"
                    value={form.roleTitle}
                    onChange={e => setForm({ ...form, roleTitle: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300"
                    placeholder="Contoh: Mekanik Senior / Kasir"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">No. WhatsApp Karyawan (untuk E-Sign)</label>
                  <input
                    type="tel"
                    value={form.employeePhone}
                    onChange={e => setForm({ ...form, employeePhone: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                    placeholder="0812xxxxxxxx"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">NIK KTP (Opsional)</label>
                  <input
                    type="text"
                    value={form.employeeNik}
                    onChange={e => setForm({ ...form, employeeNik: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                    placeholder="16 digit NIK"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Alamat Domisili (Opsional)</label>
                  <input
                    type="text"
                    value={form.employeeAddress}
                    onChange={e => setForm({ ...form, employeeAddress: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300"
                    placeholder="Alamat tempat tinggal"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Tanggal Mulai Kerja</label>
                  <input
                    type="date"
                    value={form.startDate}
                    onChange={e => setForm({ ...form, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Tanggal Berakhir (Kosongkan jika Tetap)</label>
                  <input
                    type="date"
                    value={form.endDate}
                    onChange={e => setForm({ ...form, endDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Gaji Pokok / Bulan (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.baseSalary}
                    onChange={e => setForm({ ...form, baseSalary: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                    placeholder="Contoh: 2500000"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Uang Makan / Tunjangan / Bulan (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.mealAllowance}
                    onChange={e => setForm({ ...form, mealAllowance: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                    placeholder="Contoh: 500000"
                  />
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Jadwal / Jam Kerja</label>
                <input
                  type="text"
                  value={form.workHours}
                  onChange={e => setForm({ ...form, workHours: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  Catatan Skema Komisi (Opsional — Kosongkan untuk otomatis baca dari Profil Mekanik)
                </label>
                <input
                  type="text"
                  value={form.commissionSnapshot}
                  onChange={e => setForm({ ...form, commissionSnapshot: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                  placeholder="Otomatis terisi dari komisi mekanik di sistem bila kosong"
                />
              </div>

              <div className="p-3.5 rounded-2xl bg-orange-50 border border-orange-200 text-orange-900 flex items-start gap-2">
                <ShieldCheck size={16} className="text-orange-600 shrink-0 mt-0.5" />
                <span>
                  Template ini menyertakan <strong>{sopList.length} poin SOP wajib</strong> yang harus dibaca &amp; dicentang karyawan saat menandatangani kontrak.
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => setStep('preview')}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Tinjau SOP &amp; Terbitkan</span>
                  <ArrowRight size={15} />
                </button>
              </div>
            </div>
          ) : step === 'preview' ? (
            <div className="space-y-4 text-xs">
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="font-black text-slate-900 text-sm">{form.title}</div>
                <div className="text-slate-600">
                  Karyawan: <strong>{employee.name}</strong> ({form.roleTitle}) • {form.contractKind}
                </div>
                <div className="text-slate-600">
                  Mulai: <strong>{form.startDate}</strong> {form.endDate ? `s/d ${form.endDate}` : '(Tetap)'} • Jam Kerja: {form.workHours}
                </div>
              </div>

              <div>
                <div className="font-black text-slate-800 mb-2">
                  Lampiran Poin SOP Wajib ({sopList.length} Poin):
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {sopList.map((item, idx) => (
                    <div key={item.id} className="p-3 rounded-xl bg-white border border-slate-200">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">
                          {idx + 1}. {item.title}
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">
                          {item.category}
                        </span>
                      </div>
                      <p className="text-slate-600 mt-1 leading-relaxed">{item.detail}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-between gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setStep('form')}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft size={14} /> Kembali Edit
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleIssueDocument}
                  className="px-5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-slate-950 font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? <RefreshCw size={14} className="animate-spin" /> : <FileSignature size={15} />}
                  <span>{submitting ? 'Menerbitkan...' : 'Terbitkan Dokumen Resmi'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5 text-center py-2">
              <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} />
              </div>
              <div>
                <h4 className="text-lg font-black text-slate-900">Kontrak &amp; SOP Resmi Diterbitkan!</h4>
                <p className="text-xs text-slate-600 mt-1">
                  Nomor Surat: <strong className="font-mono text-slate-900">{issuedDoc?.docNumber}</strong> • Status:{' '}
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">{issuedDoc?.status}</span>
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white flex items-center gap-3 transition-all cursor-pointer"
                >
                  <Printer size={20} className="text-orange-400 shrink-0" />
                  <div>
                    <div className="text-xs font-black">Unduh / Cetak PDF A4</div>
                    <div className="text-[11px] text-slate-300">Berkop surat + kotak materai &amp; lampiran SOP</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={sendingWa}
                  onClick={handleSendWaSignLink}
                  className="p-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-3 transition-all cursor-pointer disabled:opacity-60"
                >
                  {sendingWa ? <RefreshCw size={20} className="animate-spin shrink-0" /> : <MessageCircle size={20} className="shrink-0" />}
                  <div>
                    <div className="text-xs font-black">Kirim Link TTD via WhatsApp</div>
                    <div className="text-[11px] text-emerald-100">Karyawan centang SOP &amp; tanda tangan dari HP</div>
                  </div>
                </button>
              </div>

              {waResult && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-left text-xs space-y-2">
                  <div className="font-bold text-emerald-900">
                    {waResult.gatewaySent
                      ? '✓ Terkirim otomatis lewat WhatsApp Gateway!'
                      : '✓ Link E-Sign aktif (berlaku 7 hari):'}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={waResult.signUrl}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-emerald-200 font-mono text-[11px] text-slate-700"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(waResult.signUrl);
                        toast('Tautan E-Sign disalin!', 'success');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Copy size={12} /> Salin
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Selesai &amp; Tutup
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default IssueContractModal;
