/**
 * DEPRECATED LEGACY MODULE — DO NOT USE DIRECTLY.
 * Seluruh penyimpanan offline kini terpadu dan terisolasi per `tenantId` + `userId`
 * di `src/db/offlineDb.ts` (Dexie). File ini dipertahankan hanya sebagai shim
 * kompatibilitas agar tidak membuka/menulis database `poscafe_offline_db` tanpa isolasi.
 */
import { offlineDb, purgeLegacyOfflineDatabase } from '../db/offlineDb';

export interface OfflineOrder {
  offlineId: string;
  customerName: string;
  customerPhone?: string;
  customerId?: number | null;
  tableId?: number | null;
  items: Array<{
    productId: number;
    qty: number;
    price: number;
    notes?: string;
  }>;
  subtotal: number;
  tax: number;
  serviceCharge: number;
  discount: number;
  total: number;
  pointsUsed?: number;
  paymentMethod: string;
  isPaid: boolean;
  createdAt: string;
  paidAt?: string | null;
}

export const offlineDB = {
  getProducts: () => offlineDb.getCachedProducts(),
  getCategories: () => offlineDb.getCachedCategories(),
  getTables: () => offlineDb.getCachedTables(),
  getCachedTables: () => offlineDb.getCachedTables(),
  getSettings: () => offlineDb.getCachedSettings(),
  getOfflineQueue: () => offlineDb.getPendingOrders(),
  getPendingOrders: () => offlineDb.getPendingOrders(),
  clearOfflineQueue: () => offlineDb.clearAllCache(),
  purgeLegacy: () => purgeLegacyOfflineDatabase(),
};

export { offlineDb };
