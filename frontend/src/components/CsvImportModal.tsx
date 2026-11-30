import React, { useState } from 'react';
import { X, Upload, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { getAuthHeaders } from '../utils/authToken';
import { toast } from '../utils/alert';

interface CsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  endpoint: string;
  sampleHeader: string;
  sampleExample: string;
  onSuccess: () => void;
}

export async function downloadAuthenticatedCsv(endpoint: string, fallbackFilename: string) {
  try {
    const res = await fetch(endpoint, { headers: getAuthHeaders() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast(err.error || 'Gagal mengekspor CSV.', 'error');
      return;
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fallbackFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
    toast('File CSV berhasil diunduh.', 'success');
  } catch {
    toast('Terjadi kesalahan jaringan saat mengunduh CSV.', 'error');
  }
}

export const CsvImportModal: React.FC<CsvImportModalProps> = ({
  isOpen,
  onClose,
  title,
  endpoint,
  sampleHeader,
  sampleExample,
  onSuccess
}) => {
  const [csvText, setCsvText] = useState('');
  const [updateExisting, setUpdateExisting] = useState(true);
  const [importing, setImporting] = useState(false);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvText.trim()) {
      toast('Silakan pilih file CSV atau tempel isi CSV terlebih dahulu.', 'error');
      return;
    }
    setImporting(true);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ csvText, updateExisting })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || 'Gagal mengimpor data CSV.', 'error');
        return;
      }
      toast(
        data.message ||
          `Impor selesai: ${data.createdCount || 0} dibuat, ${data.updatedCount || 0} diperbarui, ${data.skippedCount || 0} dilewati.`,
        'success'
      );
      setCsvText('');
      onSuccess();
      onClose();
    } catch {
      toast('Gagal menghubungi server saat impor CSV.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const lineCount = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={18} className="text-indigo-600" />
            <h3 className="font-black text-sm text-slate-900">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleImport} className="p-6 space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 font-mono text-[11px] text-slate-600 space-y-1">
            <div className="font-sans font-bold text-slate-700">Format Header CSV yang didukung:</div>
            <div className="break-all text-indigo-700">{sampleHeader}</div>
            <div className="break-all text-slate-500">{sampleExample}</div>
          </div>

          <div>
            <label className="font-bold text-slate-700 block mb-1">Pilih File .CSV dari Perangkat</label>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="font-bold text-slate-700">Atau Tempel Teks CSV</label>
              {lineCount > 0 && (
                <span className="text-[11px] font-bold text-emerald-600">
                  {Math.max(0, lineCount - 1)} baris data terdeteksi
                </span>
              )}
            </div>
            <textarea
              rows={6}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={`${sampleHeader}\n${sampleExample}`}
              className="w-full p-3 border border-slate-200 rounded-xl font-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={updateExisting}
              onChange={(e) => setUpdateExisting(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            Perbarui item yang sudah ada jika namanya sama (Idempoten)
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={importing}
              className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-black flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              {importing ? <RefreshCw size={14} className="animate-spin" /> : <Upload size={14} />}
              <span>{importing ? 'Mengimpor...' : 'Mulai Impor CSV'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CsvImportModal;
