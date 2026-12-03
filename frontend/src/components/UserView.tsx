import React, { useState, useEffect, useContext } from 'react';
import { Users, UserPlus, Shield, Edit, Trash2, Search, Phone, CheckCircle, XCircle, Link2, Copy, MessageSquare, KeyRound, X, RefreshCw, FileSignature, BookOpen } from 'lucide-react';
import UserModal from './UserModal';
import { IssueContractModal } from './hr/IssueContractModal';
import { HrDocumentsTab } from './hr/HrDocumentsTab';
import { POSContext } from '../context/POSContext';
import { useVertical } from '../context/VerticalContext';
import { toast, confirmAlert } from '../utils/alert';
import { safeOpenExternalUrl } from '../utils/htmlSanitizer';

const UserView = () => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [inviteForm, setInviteForm] = useState({ name: '', phone: '', email: '', role: 'CASHIER', employmentType: 'FULL_TIME' });
  const [inviteResult, setInviteResult] = useState<{ inviteUrl: string; inviteCode: string; tenantSlug?: string } | null>(null);
  const [activeHrTab, setActiveHrTab] = useState<'staff' | 'contracts' | 'templates'>('staff');
  const [contractModalEmployee, setContractModalEmployee] = useState<any>(null);
  const [latestDocByUser, setLatestDocByUser] = useState<Record<number, any>>({});
  const [hrRefreshTick, setHrRefreshTick] = useState(0);
  const posContext = useContext(POSContext);
  const { isBengkel, isCafe, isLaundry, isRental, isRetail } = useVertical();
  const outletLabel = isBengkel ? 'Bengkel' : isLaundry ? 'Laundry' : isRental ? 'Rental' : isRetail ? 'Toko' : 'Kafe';

  const roleLower = (posContext?.user?.role || '').toLowerCase();
  const isSuperUser = ['admin', 'owner', 'superadmin'].includes(roleLower);
  const canViewEmployees = (posContext?.hasPermission ? posContext.hasPermission('employees.view') : false) || isSuperUser;
  const canManageEmployees = (posContext?.hasPermission ? posContext.hasPermission('employees.manage') : false) || isSuperUser;

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const [res, hrRes] = await Promise.all([
        fetch('/api/users', { headers: { Authorization: `Bearer ${posContext?.token}` } }),
        fetch('/api/hr-documents/documents', { headers: { Authorization: `Bearer ${posContext?.token}` } }).catch(() => null)
      ]);
      if (res.ok) {
        setUsers(await res.json());
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal mengambil data user', 'error');
      }
      if (hrRes && hrRes.ok) {
        const hrData = await hrRes.json();
        const map: Record<number, any> = {};
        for (const d of hrData.documents || []) {
          if (d.status !== 'REVOKED' && !map[d.userId]) {
            map[d.userId] = d;
          }
        }
        setLatestDocByUser(map);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (posContext?.token && canViewEmployees) {
      fetchUsers();
    } else {
      setLoading(false);
    }
  }, [posContext?.token, canViewEmployees]);

  const handleDelete = async (id: number, name: string) => {
    const confirmResult = await confirmAlert('Konfirmasi', `Apakah Anda yakin ingin menonaktifkan akun staf "${name}"?`);
    if (!confirmResult.isConfirmed) return;
    try {
      const res = await fetch(`/api/users/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${posContext?.token}` }
      });
      if (res.ok) {
        toast(`Akun staf "${name}" dinonaktifkan.`, 'success');
        fetchUsers();
      } else {
        const err = await res.json();
        toast(err.error || 'Gagal menonaktifkan user', 'error');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const getRoleBadge = (role: string) => {
    const upper = (role || '').toUpperCase();
    switch (upper) {
      case 'OWNER': return 'bg-amber-100 text-amber-800 border-amber-300 font-bold';
      case 'ADMIN': return 'bg-purple-100 text-purple-700 border-purple-200 font-bold';
      case 'MANAGER': return 'bg-indigo-100 text-indigo-700 border-indigo-200 font-bold';
      case 'CASHIER':
      case 'KASIR': return 'bg-blue-100 text-blue-700 border-blue-200';
      case 'MEKANIK':
      case 'MECHANIC': return 'bg-orange-100 text-orange-800 border-orange-300 font-bold';
      case 'SERVICE_ADVISOR':
      case 'SA': return 'bg-sky-100 text-sky-800 border-sky-200 font-bold';
      case 'KITCHEN':
      case 'DAPUR': return 'bg-orange-100 text-orange-700 border-orange-200';
      case 'WAREHOUSE':
      case 'GUDANG': return 'bg-teal-100 text-teal-700 border-teal-200';
      case 'HR': return 'bg-pink-100 text-pink-700 border-pink-200';
      case 'WAITER': return 'bg-emerald-100 text-emerald-700 border-emerald-200';
      default: return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  const getEmploymentBadge = (type?: string) => {
    switch (type) {
      case 'DAILY_WORKER':
        return { label: 'Daily Worker (DW)', color: 'bg-amber-50 text-amber-700 border-amber-200' };
      case 'PART_TIME':
        return { label: 'Part Time', color: 'bg-sky-50 text-sky-700 border-sky-200' };
      case 'FULL_TIME':
      default:
        return { label: 'Full Time (Bonus Omzet)', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    }
  };

  const filteredUsers = users.filter(u => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return u.name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || (u.role && u.role.toLowerCase().includes(q));
  });

  if (!canViewEmployees) {
    return (
      <div className="p-8 text-center flex flex-col items-center justify-center gap-3">
        <Shield size={48} className="text-slate-300" />
        <h3 className="text-lg font-bold text-slate-700">Akses Terbatas</h3>
        <p className="text-sm text-slate-500">Anda memerlukan izin akses manajemen karyawan untuk melihat halaman ini.</p>
      </div>
    );
  }

  return (
    <div className="p-3 sm:p-6 pb-52 sm:pb-16 w-full flex flex-col gap-3.5 sm:gap-4">

      {/* HEADER / ACTION TOOLBAR */}
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-2.5 sm:gap-4 shrink-0">
        <div className="hidden sm:block">
          <h2 className="text-xl sm:text-2xl font-black flex items-center gap-2 text-slate-900">
            <Users className="text-primary" size={24} /> Pengguna &amp; Karyawan
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">Kelola data staf, tipe kepegawaian, dan atur izin hak akses masing-masing akun dalam outlet</p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input
              type="text"
              placeholder="Cari nama, username, role..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
            />
          </div>

          {canManageEmployees && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setInviteResult(null);
                  setInviteForm({ name: '', phone: '', email: '', role: 'CASHIER', employmentType: 'FULL_TIME' });
                  setIsInviteModalOpen(true);
                }}
                className="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs sm:text-sm font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Link2 size={15} />
                <span className="hidden sm:inline">Undang Link/OTP</span>
                <span className="sm:hidden">Undang</span>
              </button>
              <button
                onClick={() => {
                  setSelectedUser(null);
                  setIsModalOpen(true);
                }}
                className="btn btn-primary text-xs sm:text-sm px-3.5 py-2 rounded-xl flex items-center gap-1.5 shadow-sm shadow-primary/25 shrink-0"
              >
                <UserPlus size={16} />
                <span className="font-bold">Tambah Staf</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3 QUICK STATS */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveHrTab('staff')}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${activeHrTab === 'staff'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
        >
          <Users size={14} /> Daftar Staf ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveHrTab('contracts')}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${activeHrTab === 'contracts'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
        >
          <FileSignature size={14} /> Kontrak &amp; SOP Karyawan
        </button>
        <button
          type="button"
          onClick={() => setActiveHrTab('templates')}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${activeHrTab === 'templates'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
        >
          <BookOpen size={14} /> Template Master SOP
        </button>
      </div>

      {activeHrTab === 'contracts' ? (
        <HrDocumentsTab mode="archive" canManage={canManageEmployees} onRefreshTrigger={hrRefreshTick} />
      ) : activeHrTab === 'templates' ? (
        <HrDocumentsTab mode="templates" canManage={canManageEmployees} onRefreshTrigger={hrRefreshTick} />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3 shrink-0">
            <div className="p-2.5 sm:p-3.5 bg-white border border-slate-200/80 rounded-xl sm:rounded-2xl shadow-2xs flex items-center justify-between">
              <div className="min-w-0">
                <div className="text-sm sm:text-2xl font-black text-slate-900 tracking-tight">{users.length}</div>
                <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">Total Staf</div>
              </div>
              <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-blue-50 text-primary flex items-center justify-center shrink-0">
                <Users size={15} className="sm:w-5 sm:h-5" />
              </div>
            </div>

            <div className="p-2.5 sm:p-3.5 bg-white border border-slate-200/80 rounded-xl sm:rounded-2xl shadow-2xs flex items-center justify-between">
              <div className="min-w-0">
                <div className="text-sm sm:text-2xl font-black text-emerald-600 tracking-tight">{users.filter(u => u.status === 'Aktif').length}</div>
                <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">Staf Aktif</div>
              </div>
              <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle size={15} className="sm:w-5 sm:h-5" />
              </div>
            </div>

            <div className="p-2.5 sm:p-3.5 bg-white border border-slate-200/80 rounded-xl sm:rounded-2xl shadow-2xs flex items-center justify-between">
              <div className="min-w-0">
                <div className="text-sm sm:text-2xl font-black text-indigo-600 tracking-tight">{new Set(users.map(u => u.role)).size}</div>
                <div className="text-[10px] sm:text-xs font-semibold text-slate-500 truncate">Jabatan / Role</div>
              </div>
              <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                <Shield size={15} className="sm:w-5 sm:h-5" />
              </div>
            </div>
          </div>

          {/* STAFF LIST TABLE (DESKTOP) & CARDS (MOBILE) */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden flex flex-col">
            {loading ? (
              <div className="p-8 text-center text-slate-400 text-sm">Memuat data staf...</div>
            ) : filteredUsers.length === 0 ? (
              <div className="p-12 text-center flex flex-col items-center justify-center gap-2">
                <Users size={36} className="text-slate-300" />
                <p className="text-sm font-semibold text-slate-600">Tidak ada staf yang cocok</p>
                <p className="text-xs text-slate-400">Coba ubah kata kunci pencarian atau tambahkan staf baru.</p>
              </div>
            ) : (
              <>
                {/* MOBILE CARD VIEW (< md) */}
                <div className="md:hidden divide-y divide-slate-100">
                  {filteredUsers.map((u) => {
                    const empBadge = getEmploymentBadge(u.employmentType);
                    return (
                      <div key={u.id} className="p-3 sm:p-4 space-y-2.5 bg-white hover:bg-slate-50/50 transition-colors">
                        {/* Header: Avatar, Name, Username, Role, Status */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-50 to-primary/10 border border-indigo-100 flex items-center justify-center text-primary font-black text-sm shrink-0 shadow-2xs">
                              {u.name ? u.name.charAt(0).toUpperCase() : 'U'}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 text-sm truncate">{u.name}</div>
                              <div className="text-[11px] text-slate-400 font-mono">@{u.username}</div>
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] border font-bold ${getRoleBadge(u.role)}`}>
                              {u.role}
                            </span>
                            <span className={`inline-flex items-center gap-1 text-[10px] font-semibold ${u.status === 'Aktif' ? 'text-emerald-600' : 'text-slate-400'}`}>
                              {u.status === 'Aktif' ? <CheckCircle size={12} className="text-emerald-500" /> : <XCircle size={12} className="text-slate-400" />}
                              {u.status}
                            </span>
                          </div>
                        </div>

                        {/* Employment Type & Permissions */}
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[10px] border font-medium ${empBadge.color}`}>
                            {empBadge.label}
                          </span>
                          {u.permissions?.canVoid && (
                            <span className="bg-rose-50 text-rose-700 border border-rose-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Void</span>
                          )}
                          {u.permissions?.canDiscount && (
                            <span className="bg-amber-50 text-amber-700 border border-amber-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Diskon</span>
                          )}
                          {u.permissions?.canEditMenu && (
                            <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Menu</span>
                          )}
                          {u.permissions?.canViewReports && (
                            <span className="bg-purple-50 text-purple-700 border border-purple-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Laporan</span>
                          )}
                          {(u.role === 'OWNER' || u.role === 'Admin' || u.role === 'ADMIN') && (
                            <span className="bg-slate-100 text-slate-600 text-[10px] px-1.5 py-0.5 rounded font-bold">Akses Penuh</span>
                          )}
                        </div>

                        {/* Action Buttons for Mobile */}
                        {canManageEmployees && (
                          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                            <button
                              onClick={() => setContractModalEmployee(u)}
                              className="px-3 py-1.5 text-xs font-bold text-orange-700 bg-orange-50 hover:bg-orange-100 border border-orange-200 rounded-lg flex items-center gap-1.5 transition-all active:scale-95"
                            >
                              <FileSignature size={13} /> Kontrak &amp; SOP
                            </button>
                            <button
                              onClick={() => {
                                setSelectedUser(u);
                                setIsModalOpen(true);
                              }}
                              className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5 transition-all active:scale-95"
                            >
                              <Edit size={13} className="text-primary" /> Edit
                            </button>
                            {u.role !== 'Admin' && u.role !== 'OWNER' && u.role !== 'ADMIN' && (
                              <button
                                onClick={() => handleDelete(u.id, u.name)}
                                className="px-3 py-1.5 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-lg flex items-center gap-1.5 transition-all active:scale-95"
                              >
                                <Trash2 size={13} /> Nonaktifkan
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* DESKTOP TABLE VIEW (>= md) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="bg-slate-50/80 border-b border-slate-200/80 text-slate-500 font-semibold uppercase tracking-wider text-[10px] sm:text-xs">
                      <tr>
                        <th className="py-3 px-4">Nama / Username</th>
                        <th className="py-3 px-4">Role &amp; Jabatan</th>
                        <th className="py-3 px-4">Tipe Kepegawaian</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Izin Fitur Utama</th>
                        {canManageEmployees && <th className="py-3 px-4 text-right">Aksi</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {filteredUsers.map((u) => {
                        const empBadge = getEmploymentBadge(u.employmentType);
                        return (
                          <tr key={u.id} className="hover:bg-slate-50/50 transition-colors">
                            <td className="py-3.5 px-4">
                              <div className="font-bold text-slate-900">{u.name}</div>
                              <div className="text-xs text-slate-400 font-mono">@{u.username}</div>
                            </td>
                            <td className="py-3.5 px-4">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] border ${getRoleBadge(u.role)}`}>
                                {u.role}
                              </span>
                            </td>
                            <td className="py-3.5 px-4">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11px] border font-medium ${empBadge.color}`}>
                                {empBadge.label}
                              </span>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="flex flex-col gap-1">
                                <span className={`inline-flex items-center gap-1 text-xs font-semibold ${u.status === 'Aktif' ? 'text-emerald-600' : 'text-slate-400'}`}>
                                  {u.status === 'Aktif' ? <CheckCircle size={14} /> : <XCircle size={14} />}
                                  {u.status}
                                </span>
                                {latestDocByUser[u.id] ? (
                                  <span
                                    className={`inline-flex w-fit items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${latestDocByUser[u.id].status === 'SIGNED'
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                      }`}
                                  >
                                    {latestDocByUser[u.id].status === 'SIGNED' ? '✓ SOP & Kontrak Sah' : '⏳ Menunggu TTD'}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400">Belum ada kontrak</span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="flex flex-wrap gap-1 max-w-xs">
                                {u.permissions?.canVoid && (
                                  <span className="bg-rose-50 text-rose-700 border border-rose-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Void</span>
                                )}
                                {u.permissions?.canDiscount && (
                                  <span className="bg-amber-50 text-amber-700 border border-amber-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Diskon</span>
                                )}
                                {u.permissions?.canEditMenu && (
                                  <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Menu</span>
                                )}
                                {u.permissions?.canViewReports && (
                                  <span className="bg-purple-50 text-purple-700 border border-purple-200 text-[10px] px-1.5 py-0.5 rounded font-medium">Laporan</span>
                                )}
                                {(u.role === 'OWNER' || u.role === 'Admin' || u.role === 'ADMIN') && (
                                  <span className="bg-slate-100 text-slate-600 text-[10px] px-1.5 py-0.5 rounded font-bold">Akses Penuh</span>
                                )}
                              </div>
                            </td>
                            {canManageEmployees && (
                              <td className="py-3.5 px-4 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <button
                                    onClick={() => setContractModalEmployee(u)}
                                    className="px-2.5 py-1.5 text-[11px] font-bold text-orange-700 bg-orange-50 hover:bg-orange-100 border border-orange-200 rounded-lg inline-flex items-center gap-1 transition-all cursor-pointer"
                                    title="Terbitkan Kontrak Kerja & SOP"
                                  >
                                    <FileSignature size={14} /> Kontrak
                                  </button>
                                  <button
                                    onClick={() => {
                                      setSelectedUser(u);
                                      setIsModalOpen(true);
                                    }}
                                    className="p-1.5 text-slate-500 hover:text-primary hover:bg-slate-100 rounded-lg transition-all"
                                    title="Edit Karyawan"
                                  >
                                    <Edit size={16} />
                                  </button>
                                  {u.role !== 'Admin' && u.role !== 'OWNER' && (
                                    <button
                                      onClick={() => handleDelete(u.id, u.name)}
                                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all"
                                      title="Nonaktifkan"
                                    >
                                      <Trash2 size={16} />
                                    </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {isModalOpen && (
        <UserModal
          isOpen={isModalOpen}
          onClose={() => setIsModalOpen(false)}
          initialData={selectedUser}
          onSave={async (savedUser) => {
            setIsModalOpen(false);
            fetchUsers();
            if (savedUser?.id && canManageEmployees) {
              const ask = await confirmAlert(
                'Terbitkan Kontrak & SOP Sekarang?',
                `Akun staf "${savedUser.name}" berhasil dibuat. Ingin langsung menerbitkan Surat Perjanjian Kerja & SOP Jabatan (PDF A4 / WA E-Sign)?`
              );
              if (ask.isConfirmed) {
                setContractModalEmployee(savedUser);
              }
            }
          }}
        />
      )}

      <IssueContractModal
        isOpen={!!contractModalEmployee}
        onClose={() => setContractModalEmployee(null)}
        employee={contractModalEmployee}
        onIssued={() => {
          fetchUsers();
          setHrRefreshTick(t => t + 1);
        }}
      />

      {isInviteModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <Link2 size={18} className="text-indigo-600" />
                <h3 className="font-black text-sm text-slate-900">Undang Staf via Link / OTP</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsInviteModalOpen(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {inviteResult ? (
              <div className="p-6 space-y-4 text-xs">
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
                  <div className="font-black text-emerald-900 text-sm">✓ Undangan Berhasil Dibuat</div>
                  {inviteResult.tenantSlug && (
                    <div>
                      <span className="text-emerald-700 block">Kode / Slug {outletLabel}:</span>
                      <span className="font-mono text-sm font-black text-emerald-950">
                        {inviteResult.tenantSlug}
                      </span>
                    </div>
                  )}
                  <div>
                    <span className="text-emerald-700 block">Kode OTP Aktivasi (berlaku 24 jam):</span>
                    <span className="font-mono text-lg font-black text-emerald-950 tracking-widest">
                      {inviteResult.inviteCode}
                    </span>
                  </div>
                  <div>
                    <span className="text-emerald-700 block">Link Aktivasi Staf:</span>
                    <span className="font-mono text-[11px] text-indigo-700 break-all">
                      {`${window.location.origin}${inviteResult.inviteUrl}`}
                    </span>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const fullUrl = `${window.location.origin}${inviteResult.inviteUrl}`;
                      navigator.clipboard.writeText(`Link Aktivasi CodePOS: ${fullUrl}\nKode ${outletLabel}: ${inviteResult.tenantSlug || '-'}\nKode OTP: ${inviteResult.inviteCode}`);
                      toast('Link & OTP undangan disalin!', 'success');
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Copy size={14} /> Salin Link &amp; OTP
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const fullUrl = `${window.location.origin}${inviteResult.inviteUrl}`;
                      const text = `Halo ${inviteForm.name}, silakan aktifkan akun staf Anda (${inviteForm.role}) di tautan berikut:\n${fullUrl}\nKode ${outletLabel}: ${inviteResult.tenantSlug || '-'}\nKode OTP: ${inviteResult.inviteCode}`;
                      const phoneDigits = inviteForm.phone.replace(/[^0-9]/g, '');
                      const waPhone = phoneDigits.startsWith('0') ? '62' + phoneDigits.slice(1) : phoneDigits;
                      safeOpenExternalUrl(`https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`);
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquare size={14} /> Kirim WA
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setInviting(true);
                  try {
                    const res = await fetch('/api/users/invite', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${posContext?.token || ''}`
                      },
                      body: JSON.stringify(inviteForm)
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      toast(data.error || 'Gagal membuat undangan staf.', 'error');
                      return;
                    }
                    toast(data.message || 'Undangan berhasil dibuat!', 'success');
                    setInviteResult({ inviteUrl: data.inviteUrl, inviteCode: data.inviteCode, tenantSlug: data.tenantSlug });
                  } catch {
                    toast('Gagal menghubungi server.', 'error');
                  } finally {
                    setInviting(false);
                  }
                }}
                className="p-6 space-y-3 text-xs"
              >
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Nama Calon Staf *</label>
                  <input
                    type="text"
                    required
                    value={inviteForm.name}
                    onChange={(e) => setInviteForm({ ...inviteForm, name: e.target.value })}
                    placeholder={isBengkel ? 'Contoh: Budi Mekanik' : isCafe ? 'Contoh: Rina Barista' : 'Contoh: Andi Kasir'}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">No. WhatsApp</label>
                    <input
                      type="tel"
                      value={inviteForm.phone}
                      onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })}
                      placeholder="0812xxxxxxxx"
                      className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Jabatan / Role</label>
                    <select
                      value={inviteForm.role}
                      onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-xl font-bold bg-white"
                    >
                      <option value="CASHIER">Kasir</option>
                      {isBengkel ? (
                        <>
                          <option value="MEKANIK">Mekanik / Teknisi</option>
                          <option value="SERVICE_ADVISOR">Service Advisor (SA)</option>
                          <option value="WAREHOUSE">Gudang Sparepart</option>
                        </>
                      ) : isCafe ? (
                        <>
                          <option value="BARISTA">Barista</option>
                          <option value="KITCHEN">Dapur (Kitchen)</option>
                          <option value="WAITER">Waiter / Pelayan</option>
                        </>
                      ) : (
                        <option value="WAREHOUSE">Gudang / Stok</option>
                      )}
                      <option value="MANAGER">Manager</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Email (Opsional)</label>
                  <input
                    type="email"
                    value={inviteForm.email}
                    onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                    placeholder={isBengkel ? 'staf@bengkel.id' : isCafe ? 'staf@kafe.id' : 'staf@usaha.id'}
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-semibold"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsInviteModalOpen(false)}
                    className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-bold cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={inviting}
                    className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-black flex items-center gap-1.5 cursor-pointer"
                  >
                    {inviting ? <RefreshCw size={14} className="animate-spin" /> : <KeyRound size={14} />}
                    <span>{inviting ? 'Membuat...' : 'Buat Link & OTP'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

    </div>
  );
};

export default UserView;
