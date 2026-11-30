import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { offlineDb, purgeLegacyOfflineDatabase } from '../db/offlineDb';
import { syncEngine } from '../services/syncEngine';
import { LocalDataService } from '../services/LocalDataService';
import { LocalBackupService } from '../services/LocalBackupService';
import { toast } from '../utils/alert';
import useSocket, { reconnectSocket, disconnectSocket } from '../hooks/useSocket';
import { installGlobalApiInterceptor } from '../utils/apiClient';

// Interfaces
export interface User {
  id: number;
  name?: string;
  username: string;
  role: string;
  roleId?: string;
  tenantId?: string;
  outletId?: string;
  businessType?: 'CAFE' | 'BENGKEL' | 'RETAIL' | 'LAUNDRY' | string;
  permissionKeys?: string[];
  permissions: {
    canVoid: boolean;
    canDiscount: boolean;
    canEditMenu: boolean;
    canViewReports: boolean;
    canManageStaff?: boolean;
  };
  isPlatformAdmin?: boolean;
  memberships?: Array<{
    tenantId: string;
    tenantName: string;
    tenantSlug: string;
    roleName: string;
    status: string;
    businessType?: string;
  }>;
}

export interface SubscriptionStatus {
  isReadOnly: boolean;
  isExpired?: boolean;
  isSuspended?: boolean;
  status?: string;
  planName?: string;
  planCode?: string;
  daysRemaining?: number;
  message?: string;
}

interface POSContextType {
  user: User | null;
  token: string | null;
  settings: any;
  activeShift: any | null;
  features: string[];
  tenantPlan: any | null;
  subscriptionStatus: SubscriptionStatus | null;
  isOnline: boolean;
  isStandalone: boolean;
  offlineQueueCount: number;
  login: (userData: User, token: string, refreshToken?: string) => void;
  logout: () => void;
  hasPermission: (permissionKey: string) => boolean;
  hasFeature: (featureKey: string) => boolean;
  fetchSettings: () => Promise<void>;
  fetchActiveShift: () => Promise<void>;
  openOfflineShift: (shiftData: any) => Promise<any> | void;
  closeOfflineShift: (physicalAmount?: number, notes?: string) => Promise<any> | void;
  fetchTenantFeatures: () => Promise<void>;
  fetchSubscriptionStatus: () => Promise<void>;
  syncOfflineOrders: (authToken?: string) => Promise<void>;
  refreshOfflineQueueCount: () => Promise<void>;
  triggerHaptic: (duration?: number) => void;
  setStandaloneMode: (val: boolean) => void;
  triggerAutoBackup: () => Promise<void>;
}

export const POSContext = createContext<POSContextType | undefined>(undefined);

export const usePOS = () => {
  const context = useContext(POSContext);
  if (!context) {
    throw new Error('usePOS must be used within a POSProvider');
  }
  return context;
};

export const POSProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const savedUser = localStorage.getItem('pos_user');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState<string | null>(() => {
    return localStorage.getItem('pos_token') || null;
  });
  const [settings, setSettings] = useState<any>(null);
  const [activeShift, setActiveShift] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('pos_active_shift');
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (parsed && parsed.id) return parsed;
      localStorage.removeItem('pos_active_shift');
      return null;
    } catch (e) {
      return null;
    }
  });
  const [features, setFeatures] = useState<string[]>([]);
  const [tenantPlan, setTenantPlan] = useState<any | null>(null);
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(0);
  const [isStandalone, setIsStandalone] = useState<boolean>(() => {
    return import.meta.env.VITE_STANDALONE_MODE === 'true' || localStorage.getItem('pos_standalone_mode') === 'true';
  });

  const setStandaloneMode = (val: boolean) => {
    setIsStandalone(val);
    if (val) {
      localStorage.setItem('pos_standalone_mode', 'true');
    } else {
      localStorage.removeItem('pos_standalone_mode');
    }
  };

  const triggerAutoBackup = async () => {
    try {
      const res = await LocalBackupService.createAutoSnapshot(user?.businessType || 'RETAIL');
      if (res.success) {
        console.log(`[LocalBackup] Auto-snapshot berhasil dibuat: ${res.filename}`);
      }
    } catch (err) {
      console.warn('[LocalBackup] Gagal membuat auto-snapshot:', err);
    }
  };

  const triggerHaptic = (duration = 35) => {
    if ('vibrate' in navigator) {
      try {
        navigator.vibrate(duration);
      } catch (e) { }
    }
  };

  const hasFeature = (featureKey: string): boolean => {
    // Hanya Platform Admin / Super Admin yang bypass pembatasan fitur
    if (user?.isPlatformAdmin || user?.role === 'SUPERADMIN') return true;
    // Core features selalu aktif untuk semua paket
    if (featureKey === 'pos.cashier' || featureKey === 'inventory.basic' || featureKey === 'finance.cashflow' || featureKey === 'pos.tables') return true;
    return features.includes(featureKey);
  };

  const hasPermission = (permissionKey: string): boolean => {
    if (!user) return false;
    const roleLower = (user.role || '').toLowerCase();
    if (roleLower === 'owner' || roleLower === 'admin' || roleLower === 'superadmin' || roleLower === 'manager') return true;
    if (user.permissionKeys && Array.isArray(user.permissionKeys)) {
      return user.permissionKeys.includes(permissionKey);
    }
    // Fallback checking legacy boolean keys
    if (permissionKey === 'pos.void') return !!user.permissions?.canVoid;
    if (permissionKey === 'pos.discount') return !!user.permissions?.canDiscount;
    if (permissionKey === 'products.manage') return !!user.permissions?.canEditMenu;
    if (permissionKey === 'reports.view') return !!user.permissions?.canViewReports;
    if (permissionKey === 'employees.manage') return !!user.permissions?.canManageStaff;
    return false;
  };

  const refreshOfflineQueueCount = async () => {
    try {
      const dexieCount = await offlineDb.getAllPendingOrdersCount(user?.tenantId);
      setOfflineQueueCount(dexieCount);
    } catch (e) {
      console.error('Error getting offline queue count:', e);
    }
  };

  const fetchActiveShift = async () => {
    // 1. Mode Standalone Offline (Dexie v2)
    if (isStandalone) {
      try {
        const localShift = await LocalDataService.getActiveShift();
        setActiveShift(localShift || null);
        if (localShift) {
          localStorage.setItem('pos_active_shift', JSON.stringify(localShift));
        } else {
          localStorage.removeItem('pos_active_shift');
        }
        return;
      } catch (err) {
        console.error('Gagal membaca shift lokal standalone:', err);
      }
    }

    // 2. Mode SaaS Online
    if (!token) return;
    if (navigator.onLine) {
      try {
        const res = await fetch('/api/shifts/current', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const validShift = (data && data.id) ? data : null;
          setActiveShift(validShift);
          if (validShift) {
            localStorage.setItem('pos_active_shift', JSON.stringify(validShift));
          } else {
            localStorage.removeItem('pos_active_shift');
          }
          return;
        }
      } catch (err) {
        console.warn('Gagal fetch shift online, memuat dari local cache:', err);
      }
    }
    // Fallback jika offline atau fetch gagal
    try {
      const saved = localStorage.getItem('pos_active_shift');
      if (saved) {
        setActiveShift(JSON.parse(saved));
      }
    } catch (e) {
      console.error('Error membaca pos_active_shift:', e);
    }
  };

  const openOfflineShift = async (shiftData: any) => {
    if (isStandalone) {
      try {
        const created = await LocalDataService.openShift(
          shiftData.cashierName || user?.name || user?.username || 'Kasir Standalone',
          Number(shiftData.saldoAwal || 0),
          Number(shiftData.userId || user?.id || 1)
        );
        setActiveShift(created);
        localStorage.setItem('pos_active_shift', JSON.stringify(created));
        toast('✅ Shift kasir lokal berhasil dibuka.', 'success');
        return created;
      } catch (err) {
        console.error('Gagal membuka shift lokal:', err);
        toast('Gagal membuka shift lokal standalone.', 'error');
      }
    }
    setActiveShift(shiftData);
    try {
      localStorage.setItem('pos_active_shift', JSON.stringify(shiftData));
    } catch (e) { }
  };

  const closeOfflineShift = async (physicalAmount?: number, notes?: string) => {
    if (isStandalone && activeShift?.id) {
      try {
        const closed = await LocalDataService.closeShift(
          Number(activeShift.id),
          Number(physicalAmount || 0),
          notes
        );
        // Trigger silent auto-snapshot backup ke disk
        await triggerAutoBackup();
        setActiveShift(null);
        localStorage.removeItem('pos_active_shift');
        toast('✅ Shift kasir ditutup & cadangan otomatis (.cpb) berhasil disimpan.', 'success');
        return closed;
      } catch (err) {
        console.error('Gagal menutup shift lokal:', err);
        toast('Gagal menutup shift lokal.', 'error');
      }
    }
    setActiveShift(null);
    try {
      localStorage.removeItem('pos_active_shift');
    } catch (e) { }
  };

  const fetchSettings = async () => {
    if (!token) return;
    if (navigator.onLine) {
      try {
        const res = await fetch('/api/settings', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          setSettings(data);
          // Simpan ke Dexie IndexedDB ber-namespace tenantId
          if (user?.tenantId) {
            await offlineDb.saveCatalogToCache({ settings: { ...data, tenantId: user.tenantId } }).catch(() => { });
          }
        }
      } catch (err) {
        console.error('Gagal fetch settings online, memuat dari local cache:', err);
        const cached = await offlineDb.getCachedSettings(user?.tenantId);
        if (cached) setSettings(cached as any);
      }
    } else {
      const cached = await offlineDb.getCachedSettings(user?.tenantId);
      if (cached) {
        setSettings(cached as any);
      }
    }
  };

  const syncOfflineOrders = async (authToken?: string) => {
    const activeToken = authToken || token;
    try {
      // Sync terpadu via Dexie offlineDb + SyncEngine (POST /api/orders/sync)
      const pendingCount = await offlineDb.getAllPendingOrdersCount(user?.tenantId);
      setOfflineQueueCount(pendingCount);
      if (pendingCount === 0 || !activeToken) {
        return;
      }

      const result = await syncEngine.syncAll(activeToken, true);
      if (result.ordersSynced > 0) {
        triggerHaptic(60);
        toast(`✅ ${result.ordersSynced} transaksi offline berhasil disinkronisasikan ke server!`, 'success');
      } else if (result.errors && result.errors.length > 0) {
        toast(result.errors[0] || 'Sinkronisasi offline gagal.', 'error');
      }
      await refreshOfflineQueueCount();
    } catch (err) {
      console.error('Koneksi gagal saat auto-sync:', err);
    }
  };

  useEffect(() => {
    refreshOfflineQueueCount();

    const handleOnline = () => {
      setIsOnline(true);
      toast('🌐 Koneksi internet tersambung kembali.', 'success');
      syncOfflineOrders();
    };
    const handleOffline = () => {
      setIsOnline(false);
      toast('⚠️ Mode Offline Aktif. Transaksi disimpan di tablet.', 'warning');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [token]);

  useEffect(() => {
    const savedUser = localStorage.getItem('pos_user');
    const savedToken = localStorage.getItem('pos_token');

    if (savedUser && savedToken) {
      try {
        setUser(JSON.parse(savedUser));
        setToken(savedToken);
      } catch (e) {
        localStorage.removeItem('pos_user');
        localStorage.removeItem('pos_token');
      }
    }
  }, []);

  const socket = useSocket();

  const fetchTenantFeatures = async () => {
    if (!token) return;
    try {
      const res = await fetch('/api/features/my-features', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setFeatures(data.features || []);
      }

      const planRes = await fetch('/api/features/tenant-plan', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (planRes.ok) {
        const planData = await planRes.json();
        setTenantPlan(planData);
      }
    } catch (err) {
      console.error('Error loading tenant features:', err);
    }
  };

  const fetchSubscriptionStatus = async () => {
    if (!token || token === 'standalone_offline_token' || isStandalone || !navigator.onLine) return;
    try {
      const res = await fetch('/api/tenants/my-subscription', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.subscription) {
          setSubscriptionStatus({
            isReadOnly: Boolean(data.subscription.isReadOnly),
            isExpired: Boolean(data.subscription.isExpired),
            isSuspended: Boolean(data.subscription.isSuspended),
            status: data.subscription.status,
            planName: data.subscription.planName,
            planCode: data.subscription.planCode,
            daysRemaining: data.subscription.daysRemaining
          });
        }
      }
    } catch (err) {
      console.warn('Error loading subscription status:', err);
    }
  };

  useEffect(() => {
    if (isStandalone) {
      fetchActiveShift();
    } else if (token) {
      fetchSettings();
      fetchActiveShift();
      fetchTenantFeatures();
      fetchSubscriptionStatus();
      if (navigator.onLine) {
        syncOfflineOrders(token);
      }
    }
  }, [token, isStandalone]);

  useEffect(() => {
    installGlobalApiInterceptor({
      onTokensUpdated: (newAccessToken, newRefreshToken) => {
        setToken(newAccessToken);
        localStorage.setItem('pos_token', newAccessToken);
        if (newRefreshToken) {
          localStorage.setItem('pos_refresh_token', newRefreshToken);
        }
        reconnectSocket(newAccessToken);
      },
      onReadOnly: (message) => {
        setSubscriptionStatus((prev) => ({
          ...(prev || {}),
          isReadOnly: true,
          isExpired: true,
          message: message || 'Masa langganan telah berakhir. Sistem berada pada mode baca-saja (Read-Only).'
        }));
        toast(message || 'Masa aktif habis — Sistem masuk Mode Baca-Saja (Read-Only).', 'warning');
      },
      onSessionExpired: () => {
        toast('Sesi berakhir, silakan login ulang.', 'warning');
        logout();
      }
    });
  }, []);

  // Real-time synchronization saat shift dibuka atau ditutup
  useEffect(() => {
    if (!socket) return;

    const handleShiftChange = (data: any) => {
      console.log('[Socket.IO] Shift status updated:', data);
      if (token) {
        fetchActiveShift();
      }
    };

    const handleDiscrepancyAlert = (data: any) => {
      console.warn('[Socket.IO] Shift discrepancy alert:', data);
      const isPrivileged = user?.role?.toLowerCase() === 'admin' || user?.role?.toLowerCase() === 'owner' || user?.permissions?.canViewReports;
      if (isPrivileged) {
        const diffText = data.selisih > 0 ? `+Rp ${Number(data.selisih).toLocaleString('id-ID')} (Lebih)` : `-Rp ${Math.abs(Number(data.selisih)).toLocaleString('id-ID')} (Kurang)`;
        toast(`⚠️ [Selisih Kas Terdeteksi]: Kasir ${data.cashierName} menutup shift #${data.shiftId} dengan selisih ${diffText}!`, 'error');
      }
    };

    socket.on('shift:status_change', handleShiftChange);
    socket.on('shift:opened', handleShiftChange);
    socket.on('shift:closed', handleShiftChange);
    socket.on('shift:discrepancy_alert', handleDiscrepancyAlert);

    return () => {
      socket.off('shift:status_change', handleShiftChange);
      socket.off('shift:opened', handleShiftChange);
      socket.off('shift:closed', handleShiftChange);
      socket.off('shift:discrepancy_alert', handleDiscrepancyAlert);
    };
  }, [socket, token, user]);

  // Re-fetch shift saat tab kasir mendapatkan fokus browser kembali
  useEffect(() => {
    const handleFocus = () => {
      if (token) {
        fetchActiveShift();
      }
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [token]);

  const login = (userData: User, newToken: string, newRefreshToken?: string) => {
    const prevTenantId = localStorage.getItem('activeTenantId') || localStorage.getItem('tenantId') || user?.tenantId;
    const nextTenantId = userData.tenantId ? String(userData.tenantId) : undefined;

    // Jika berganti tenant pada perangkat yang sama, bersihkan seluruh cache IndexedDB & state shift lama
    if (prevTenantId && nextTenantId && prevTenantId !== nextTenantId) {
      setSettings(null);
      setActiveShift(null);
      setFeatures([]);
      setTenantPlan(null);
      setSubscriptionStatus(null);
      localStorage.removeItem('pos_active_shift');
      offlineDb.clearAllCache().catch(() => { });
    } else {
      purgeLegacyOfflineDatabase().catch(() => { });
    }

    setUser(userData);
    setToken(newToken);
    localStorage.setItem('pos_user', JSON.stringify(userData));
    localStorage.setItem('pos_token', newToken);
    if (newRefreshToken) {
      localStorage.setItem('pos_refresh_token', newRefreshToken);
    }
    if (nextTenantId) {
      localStorage.setItem('tenantId', nextTenantId);
      localStorage.setItem('activeTenantId', nextTenantId);
    }
    if (userData.businessType) {
      localStorage.setItem('pos_business_type', userData.businessType);
    }
    // Reconnect Socket.IO dengan Bearer token baru agar langsung bergabung ke room tenant aktif
    reconnectSocket(newToken);
  };

  const logout = async () => {
    // 0. Cabut Access & Refresh Token di server sebelum sesi lokal dihapus
    const currentToken = token || localStorage.getItem('pos_token');
    const currentRefreshToken = localStorage.getItem('pos_refresh_token');
    if (currentToken && currentToken !== 'standalone_offline_token' && navigator.onLine) {
      try {
        await Promise.race([
          fetch('/api/auth/logout', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${currentToken}`
            },
            body: JSON.stringify(currentRefreshToken ? { refreshToken: currentRefreshToken } : {})
          }),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch (e) {
        console.warn('Logout revoke fallback:', e);
      }
    }

    // 1. Putus koneksi Socket.IO seketika agar tidak menerima event toko lama
    disconnectSocket();

    // 2. Bersihkan IndexedDB Dexie secara atomik
    try {
      await offlineDb.clearAllCache();
    } catch (e) {
      console.warn('Gagal membersihkan offline cache:', e);
    }

    // 3. Reset React states
    setUser(null);
    setToken(null);
    setSettings(null);
    setActiveShift(null);
    setFeatures([]);
    setTenantPlan(null);
    setSubscriptionStatus(null);

    // 4. Bersihkan LocalStorage sesi pengguna (Konfigurasi hardware printer tetap dipertahankan)
    localStorage.removeItem('pos_user');
    localStorage.removeItem('pos_token');
    localStorage.removeItem('pos_refresh_token');
    localStorage.removeItem('tenantId');
    localStorage.removeItem('activeTenantId');
    localStorage.removeItem('pos_business_type');
    localStorage.removeItem('pos_active_shift');

    // 5. Bersihkan Session Storage dan arahkan browser:
    // Jika di root domain codenusa.id arahkan ke Landing Page (/), jika di subdomain tenant arahkan ke /login
    sessionStorage.clear();
    const hostname = window.location.hostname.toLowerCase();
    const isTenantSubdomain = hostname.endsWith('.codenusa.id') && hostname !== 'codenusa.id' && hostname !== 'www.codenusa.id';
    window.location.href = isTenantSubdomain ? '/login' : '/';
  };

  // Dynamic GUI Morphing: Terapkan warna brand tenant secara dinamis
  useEffect(() => {
    if (settings?.primaryColor) {
      document.documentElement.style.setProperty('--primary-color', settings.primaryColor);
      document.documentElement.style.setProperty('--color-primary', settings.primaryColor);
    }
  }, [settings?.primaryColor]);

  // Handle device deactivation remote event
  useEffect(() => {
    if (!socket) return;
    const handleDeviceDeactivated = () => {
      toast('Perangkat kasir telah dinonaktifkan dari dashboard pusat.', 'warning');
      logout();
    };
    socket.on('device:deactivated', handleDeviceDeactivated);
    return () => {
      socket.off('device:deactivated', handleDeviceDeactivated);
    };
  }, [socket]);

  return (
    <POSContext.Provider value={{
      user,
      token,
      settings,
      activeShift,
      features,
      tenantPlan,
      subscriptionStatus,
      isOnline,
      isStandalone,
      offlineQueueCount,
      login,
      logout,
      hasPermission,
      hasFeature,
      fetchSettings,
      fetchActiveShift,
      openOfflineShift,
      closeOfflineShift,
      fetchTenantFeatures,
      fetchSubscriptionStatus,
      syncOfflineOrders,
      refreshOfflineQueueCount,
      triggerHaptic,
      setStandaloneMode,
      triggerAutoBackup
    }}>
      {children}
    </POSContext.Provider>
  );
};
