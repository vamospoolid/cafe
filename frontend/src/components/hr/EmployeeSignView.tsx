import React, { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import {
  FileSignature,
  CheckCircle2,
  AlertCircle,
  Printer,
  RotateCcw,
  ShieldCheck,
  RefreshCw
} from 'lucide-react';
import { toast } from '../../utils/alert';
import { generateEmployeeContractSopPDF, type HrSopItem } from '../../utils/hrDocumentPdf';

export const EmployeeSignView: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [doc, setDoc] = useState<any>(null);
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});
  const [signerName, setSignerName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [hasDrawn, setHasDrawn] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    if (!token) {
      setError('Tautan tanda tangan tidak valid.');
      setLoading(false);
      return;
    }

    const fetchDoc = async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/hr-documents/public/sign/${encodeURIComponent(token)}`);
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Dokumen tidak ditemukan atau sudah tidak berlaku.');
          return;
        }
        setDoc(data);
        setSignerName(data.signerNameConfirmed || data.employeeName || '');
        if (Array.isArray(data.sopAcceptedIds)) {
          const map: Record<string, boolean> = {};
          data.sopAcceptedIds.forEach((id: string) => {
            map[id] = true;
          });
          setCheckedIds(map);
        }
      } catch {
        setError('Gagal menghubungi server. Periksa koneksi internet Anda.');
      } finally {
        setLoading(false);
      }
    };
    fetchDoc();
  }, [token]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e);
    drawingRef.current = true;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    setHasDrawn(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const sopList: HrSopItem[] = doc?.sopChecklist || [];
  const allRequiredChecked = sopList.every(item => !item.required || !!checkedIds[item.id]);

  const handleSubmitSign = async () => {
    if (!token || !doc) return;
    if (!allRequiredChecked) {
      toast('Mohon centang semua poin SOP wajib terlebih dahulu.', 'warning');
      return;
    }
    if (!hasDrawn || !canvasRef.current) {
      toast('Mohon bubuhkan tanda tangan Anda di kotak tanda tangan.', 'warning');
      return;
    }

    const signatureDataUrl = canvasRef.current.toDataURL('image/png');
    const acceptedSopIds = Object.keys(checkedIds).filter(k => checkedIds[k]);

    setSubmitting(true);
    try {
      const res = await fetch(`/api/hr-documents/public/sign/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signatureDataUrl,
          acceptedSopIds,
          signerNameConfirmed: signerName.trim() || doc.employeeName
        })
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || 'Gagal menyimpan tanda tangan digital.', 'error');
        return;
      }

      setDoc((prev: any) => ({
        ...prev,
        status: 'SIGNED',
        signedAt: data.signedAt,
        signerNameConfirmed: data.signerNameConfirmed,
        signatureDataUrl,
        sopAcceptedIds: acceptedSopIds
      }));
      toast('✅ Kontrak Kerja & SOP berhasil disetujui dan ditandatangani!', 'success');
    } catch {
      toast('Terjadi kendala jaringan saat menyimpan tanda tangan.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!doc) return;
    await generateEmployeeContractSopPDF(doc, {
      storeName: doc.store?.storeName,
      address: doc.store?.address,
      phone: doc.store?.phone,
      logoUrl: doc.store?.logoUrl
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6 text-white">
        <div className="flex flex-col items-center gap-3 text-xs font-bold text-slate-300">
          <RefreshCw size={24} className="animate-spin text-orange-400" />
          <span>Memuat Dokumen Kontrak Kerja &amp; SOP...</span>
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl p-6 max-w-md w-full text-center space-y-3 shadow-2xl">
          <AlertCircle size={36} className="text-rose-500 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Dokumen Tidak Dapat Dibuka</h1>
          <p className="text-xs text-slate-600 leading-relaxed">{error}</p>
        </div>
      </div>
    );
  }

  const isSigned = doc.status === 'SIGNED';

  return (
    <div className="min-h-screen bg-slate-100 py-6 px-3 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Letterhead Card */}
        <div className="bg-slate-900 text-white rounded-3xl p-6 shadow-xl border border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {doc.store?.logoUrl ? (
                <img
                  src={doc.store.logoUrl}
                  alt={doc.store.storeName}
                  className="w-12 h-12 rounded-2xl object-cover bg-white p-1"
                />
              ) : (
                <div className="w-12 h-12 rounded-2xl bg-orange-500/20 border border-orange-400/40 flex items-center justify-center text-orange-400">
                  <FileSignature size={24} />
                </div>
              )}
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wider text-orange-400">
                  {doc.store?.storeName}
                </div>
                <h1 className="text-lg sm:text-xl font-black text-white">{doc.title}</h1>
                <div className="text-xs text-slate-300 font-mono mt-0.5">{doc.docNumber}</div>
              </div>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-black ${
                isSigned
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
              }`}
            >
              {isSigned ? '✓ SUDAH DITANDATANGANI' : 'MENUNGGU PERSETUJUAN'}
            </span>
          </div>
        </div>

        {/* Contract Text */}
        <div className="bg-white rounded-3xl p-5 sm:p-7 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
              1. Isi Surat Perjanjian Kerja
            </h2>
            <span className="text-xs font-bold text-slate-500">{doc.roleTitle}</span>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm text-slate-700 leading-relaxed">
            {doc.renderedContractBody}
          </pre>
        </div>

        {/* SOP Checklist */}
        <div className="bg-white rounded-3xl p-5 sm:p-7 border border-slate-200 shadow-xs space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
              2. Persetujuan SOP Jabatan &amp; Tata Tertib ({sopList.length} Poin)
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {isSigned
                ? 'Seluruh poin SOP di bawah telah Anda setujui.'
                : 'Centang setiap poin di bawah sebagai tanda Anda telah membaca dan bersedia mematuhinya.'}
            </p>
          </div>

          <div className="space-y-2.5">
            {sopList.map((item, idx) => {
              const checked = !!checkedIds[item.id];
              return (
                <label
                  key={item.id}
                  className={`flex items-start gap-3 p-3.5 rounded-2xl border transition-all ${
                    isSigned ? 'cursor-default' : 'cursor-pointer'
                  } ${
                    checked
                      ? 'bg-emerald-50/70 border-emerald-300'
                      : 'bg-slate-50 border-slate-200 hover:border-orange-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={isSigned}
                    checked={checked}
                    onChange={e => setCheckedIds(prev => ({ ...prev, [item.id]: e.target.checked }))}
                    className="mt-1 w-4 h-4 accent-emerald-600 shrink-0"
                  />
                  <div className="text-xs">
                    <div className="font-extrabold text-slate-900">
                      {idx + 1}. {item.title}{' '}
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 ml-1">
                        {item.category}
                      </span>
                    </div>
                    <p className="text-slate-600 mt-1 leading-relaxed">{item.detail}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        {/* Signature Section */}
        <div className="bg-white rounded-3xl p-5 sm:p-7 border border-slate-200 shadow-xs space-y-4">
          {isSigned ? (
            <div className="text-center space-y-4 py-2">
              <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} />
              </div>
              <div>
                <h3 className="text-lg font-black text-slate-900">Dokumen Sah &amp; Telah Ditandatangani</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Disetujui oleh <strong>{doc.signerNameConfirmed || doc.employeeName}</strong> pada{' '}
                  {new Date(doc.signedAt).toLocaleString('id-ID')}
                </p>
              </div>
              {doc.signatureDataUrl && (
                <div className="inline-block p-3 rounded-2xl bg-slate-50 border border-slate-200">
                  <img src={doc.signatureDataUrl} alt="Tanda tangan" className="h-24 mx-auto" />
                </div>
              )}
              <div>
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold inline-flex items-center gap-2 shadow-md cursor-pointer"
                >
                  <Printer size={15} />
                  <span>Unduh Salinan PDF A4 Saya</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                  3. Tanda Tangan Digital Karyawan
                </h2>
                <button
                  type="button"
                  onClick={clearSignature}
                  className="text-xs font-bold text-slate-500 hover:text-rose-600 flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw size={13} /> Ulangi TTD
                </button>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Konfirmasi Nama Lengkap</label>
                <input
                  type="text"
                  value={signerName}
                  onChange={e => setSignerName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-bold"
                />
              </div>

              <div>
                <div className="text-xs text-slate-500 mb-1.5">
                  Gambar tanda tangan Anda dengan jari / mouse di kotak bawah ini:
                </div>
                <canvas
                  ref={canvasRef}
                  width={640}
                  height={200}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerLeave={handlePointerUp}
                  className="w-full h-44 bg-slate-50 border-2 border-dashed border-slate-300 rounded-2xl touch-none cursor-crosshair"
                />
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-start gap-2">
                <ShieldCheck size={15} className="text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  Dengan menekan tombol di bawah, tanda tangan digital, daftar SOP yang disetujui, waktu, dan alamat IP Anda akan dikunci secara permanen pada arsip dokumen {doc.docNumber}.
                </span>
              </div>

              <button
                type="button"
                disabled={submitting || !allRequiredChecked || !hasDrawn}
                onClick={handleSubmitSign}
                className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-black flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer"
              >
                {submitting ? <RefreshCw size={16} className="animate-spin" /> : <FileSignature size={17} />}
                <span>{submitting ? 'Menyimpan Tanda Tangan...' : 'Setujui SOP & Tanda Tangani Dokumen'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default EmployeeSignView;
