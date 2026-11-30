import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { UserCheck, KeyRound, Lock, User, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';
import { toast } from '../utils/alert';

export const AcceptInviteView: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialToken = searchParams.get('token') || '';
  const initialCode = searchParams.get('code') || '';
  const initialTenant = searchParams.get('tenant') || '';

  const [inviteToken] = useState<string>(initialToken);
  const [inviteCode, setInviteCode] = useState<string>(initialCode);
  const [tenantSlug, setTenantSlug] = useState<string>(initialTenant);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [activatedUser, setActivatedUser] = useState<{ username: string; role: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!inviteToken && (!inviteCode.trim() || !tenantSlug.trim())) {
      setError('Kode/Slug Kafe dan Kode OTP 6 digit wajib diisi jika tidak membuka langsung dari link undangan.');
      return;
    }
    if (!username.trim() || password.length < 6) {
      setError('Username wajib diisi dan password minimal 6 karakter.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/users/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(inviteToken ? { inviteToken } : {}),
          ...(!inviteToken && inviteCode.trim() ? { inviteCode: inviteCode.trim(), tenantSlug: tenantSlug.trim().toLowerCase() } : {}),
          username: username.trim().toLowerCase(),
          password,
          ...(pin.trim() ? { pin: pin.trim() } : {})
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Aktivasi akun gagal. Periksa kembali token/OTP undangan.');
        return;
      }

      toast(data.message || 'Akun staf berhasil diaktifkan!', 'success');
      setActivatedUser({
        username: data.user?.username || username.trim().toLowerCase(),
        role: data.user?.role || 'STAFF'
      });
    } catch {
      setError('Gagal menghubungi server untuk aktivasi undangan.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="bg-gradient-to-br from-indigo-950 to-slate-900 p-6 text-white text-center">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center mx-auto mb-3 text-indigo-300">
            <UserCheck size={24} />
          </div>
          <h1 className="text-lg font-black">Aktivasi Akun Staf</h1>
          <p className="text-xs text-indigo-200 mt-1">
            Buat username &amp; password Anda untuk mulai masuk ke aplikasi kasir / dapur.
          </p>
        </div>

        {activatedUser ? (
          <div className="p-6 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 size={32} />
            </div>
            <div>
              <h2 className="text-lg font-black text-slate-900">Akun Staf Aktif!</h2>
              <p className="text-xs text-slate-600 mt-1">
                Username <strong>{activatedUser.username}</strong> ({activatedUser.role}) sudah siap digunakan.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black shadow-md cursor-pointer"
            >
              Masuk ke Halaman Login →
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
            {error && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {inviteToken ? (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                ✓ Link undangan terdeteksi otomatis. Silakan lengkapi kredensial login Anda.
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Kode / Slug Kafe *</label>
                  <input
                    type="text"
                    required
                    value={tenantSlug}
                    onChange={(e) => setTenantSlug(e.target.value)}
                    placeholder="Contoh: kopinusa"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono font-bold lowercase"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Kode OTP Undangan (6 Digit) *</label>
                  <div className="relative">
                    <KeyRound size={15} className="absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      required
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="Contoh: 482910"
                      className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl font-mono font-bold"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="font-bold text-slate-700 block mb-1">Username Login *</label>
              <div className="relative">
                <User size={15} className="absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Contoh: barista_rina"
                  className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl font-semibold"
                />
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">Password Baru * (min. 6 karakter)</label>
              <div className="relative">
                <Lock size={15} className="absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimal 6 karakter"
                  className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl font-semibold"
                />
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">PIN Absensi / Switch Kasir Cepat (Opsional, 4-6 digit)</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="Contoh: 123456"
                className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono font-bold"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-black shadow-md flex items-center justify-center gap-2 cursor-pointer"
            >
              {submitting ? <RefreshCw size={15} className="animate-spin" /> : <UserCheck size={15} />}
              <span>{submitting ? 'Mengaktifkan...' : 'Aktifkan Akun Staf'}</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default AcceptInviteView;
