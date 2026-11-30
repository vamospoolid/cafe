export type TableStatusEnum = 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING';

export const VALID_TABLE_STATUSES: TableStatusEnum[] = ['AVAILABLE', 'OCCUPIED', 'RESERVED', 'CLEANING'];

/**
 * Normalizes any legacy or localized table status string to the canonical TableStatusEnum.
 */
export function normalizeTableStatus(rawStatus?: string | null): TableStatusEnum {
  if (!rawStatus) return 'AVAILABLE';
  const s = String(rawStatus).trim().toLowerCase();
  if (s === 'occupied' || s === 'terisi' || s === 'sedang makan' || s === 'in_use') {
    return 'OCCUPIED';
  }
  if (s === 'reserved' || s === 'dipesan' || s === 'booking' || s === 'booked') {
    return 'RESERVED';
  }
  if (s === 'cleaning' || s === 'dibersihkan' || s === 'kotor' || s === 'perbaikan' || s === 'maintenance') {
    return 'CLEANING';
  }
  return 'AVAILABLE';
}

/**
 * Checks if areservation time (YYYY-MM-DD + HH:mm) is within the upcoming window
 * (default: 120 minutes before arrival up to 90 minutes after scheduled time).
 */
export function isReservationWithinActiveWindow(
  resDate: string,
  resTime: string,
  nowLocalDateStr: string,
  nowLocalMinutes: number,
  windowMinutesBefore: number = 120,
  windowMinutesAfter: number = 90
): boolean {
  if (!resDate || !resTime || resDate !== nowLocalDateStr) return false;
  const parts = resTime.split(':');
  if (parts.length < 2) return false;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (isNaN(h) || isNaN(m)) return false;

  const targetMinutes = h * 60 + m;
  const diff = targetMinutes - nowLocalMinutes; // positive = in the future, negative = already passed
  return diff <= windowMinutesBefore && diff >= -windowMinutesAfter;
}

/**
 * Single source of truth for table status & occupancy across Table, Order, and Reservation.
 */
export function resolveTableStatus(params: {
  rawStatus?: string | null;
  hasActiveOrder: boolean;
  hasUpcomingReservation: boolean;
}): TableStatusEnum {
  if (params.hasActiveOrder) {
    return 'OCCUPIED';
  }
  const normalized = normalizeTableStatus(params.rawStatus);
  if (normalized === 'CLEANING') {
    return 'CLEANING';
  }
  if (params.hasUpcomingReservation) {
    return 'RESERVED';
  }
  return 'AVAILABLE';
}

/**
 * Backfills/migrates legacy Table.status values in the database to canonical enum strings.
 */
export async function migrateLegacyTableStatuses(prisma: any, tenantId?: string) {
  const scope = tenantId ? { tenantId } : {};
  await Promise.all([
    prisma.table.updateMany({
      where: { ...scope, status: { in: ['Aktif', 'Kosong', 'Available', 'available', 'Tersedia'] } },
      data: { status: 'AVAILABLE' },
    }),
    prisma.table.updateMany({
      where: { ...scope, status: { in: ['Terisi', 'Occupied', 'occupied'] } },
      data: { status: 'OCCUPIED' },
    }),
    prisma.table.updateMany({
      where: { ...scope, status: { in: ['Dipesan', 'Reserved', 'reserved', 'Booking'] } },
      data: { status: 'RESERVED' },
    }),
    prisma.table.updateMany({
      where: { ...scope, status: { in: ['Cleaning', 'cleaning', 'Dibersihkan', 'Perbaikan'] } },
      data: { status: 'CLEANING' },
    }),
  ]);
}
