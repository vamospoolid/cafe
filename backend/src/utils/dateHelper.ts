/**
 * Backend Date & Timezone Helper: Dynamic per-tenant timezone conversion.
 * Supports IANA timezones ("Asia/Jakarta", "Asia/Makassar", "Asia/Jayapura"),
 * Indonesian shorthand ("WIB", "WITA", "WIT"), or numeric offset minutes (-420, -480, -540).
 * All timestamps in database are stored in UTC.
 */

export function resolveTimezoneOffsetMinutes(tzOrOffset?: number | string | null): number {
  if (tzOrOffset === undefined || tzOrOffset === null || tzOrOffset === '') {
    return -420; // Default Asia/Jakarta (UTC+7)
  }

  if (typeof tzOrOffset === 'number' && !isNaN(tzOrOffset)) {
    return tzOrOffset;
  }

  const raw = String(tzOrOffset).trim();
  const parsedNum = Number(raw);
  if (!isNaN(parsedNum) && raw !== '') {
    return parsedNum;
  }

  const upper = raw.toUpperCase();
  if (upper === 'WIB' || upper === 'ASIA/JAKARTA' || upper === 'ASIA/PONTIANAK' || upper === 'UTC+7') {
    return -420; // UTC+7
  }
  if (upper === 'WITA' || upper === 'ASIA/MAKASSAR' || upper === 'ASIA/DENPASAR' || upper === 'ASIA/BALIKPAPAN' || upper === 'UTC+8') {
    return -480; // UTC+8
  }
  if (upper === 'WIT' || upper === 'ASIA/JAYAPURA' || upper === 'UTC+9') {
    return -540; // UTC+9
  }

  // Fallback for any valid IANA timezone using Intl.DateTimeFormat
  try {
    const now = new Date();
    const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzDate = new Date(now.toLocaleString('en-US', { timeZone: raw }));
    const diffMinutes = Math.round((utcDate.getTime() - tzDate.getTime()) / 60000);
    if (!isNaN(diffMinutes)) {
      return diffMinutes;
    }
  } catch (_) {}

  return -420;
}

/**
 * Returns a Date shifted so its UTC getters (.getUTCHours(), .getUTCMinutes(), .toISOString())
 * reflect the wall-clock time in the given tenant timezone.
 */
export function getNowInTimezone(tzOrOffset?: number | string | null, referenceDate?: Date): Date {
  const offsetMinutes = resolveTimezoneOffsetMinutes(tzOrOffset);
  const baseMs = referenceDate ? referenceDate.getTime() : Date.now();
  return new Date(baseMs - offsetMinutes * 60 * 1000);
}

/**
 * Returns minutes since midnight (0..1439) in the given tenant timezone.
 */
export function getLocalMinutesSinceMidnight(tzOrOffset?: number | string | null, referenceDate?: Date): number {
  const local = getNowInTimezone(tzOrOffset, referenceDate);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/**
 * Returns UTC start and end Date objects corresponding to a given local date string (YYYY-MM-DD).
 */
export function getLocalDateRange(dateStr: string, tzOrOffset?: number | string | null) {
  const offset = resolveTimezoneOffsetMinutes(tzOrOffset);

  const parts = dateStr.split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);

  const startUtc = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) + offset * 60 * 1000);
  const endUtc = new Date(Date.UTC(year, month, day, 23, 59, 59, 999) + offset * 60 * 1000);

  return { startUtc, endUtc };
}

/**
 * Returns UTC start and end Date objects for a date range (startDate to endDate).
 */
export function getCustomDateRange(startDateStr: string, endDateStr: string, tzOrOffset?: number | string | null) {
  const { startUtc } = getLocalDateRange(startDateStr, tzOrOffset);
  const { endUtc } = getLocalDateRange(endDateStr, tzOrOffset);
  return { startUtc, endUtc };
}

/**
 * Returns the current date formatted as YYYYMMDD in the tenant's timezone for order number generation.
 */
export function getLocalOrderDatePrefix(tzOrOffset: number | string = -420): string {
  const localTime = getNowInTimezone(tzOrOffset);
  const year = localTime.getUTCFullYear();
  const month = String(localTime.getUTCMonth() + 1).padStart(2, '0');
  const day = String(localTime.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

/**
 * Returns today's date (or the date of referenceDate) formatted as YYYY-MM-DD in the tenant's timezone.
 */
export function getTodayDateStr(tzOrOffset: number | string = -420, referenceDate?: Date): string {
  const localTime = getNowInTimezone(tzOrOffset, referenceDate);
  const year = localTime.getUTCFullYear();
  const month = String(localTime.getUTCMonth() + 1).padStart(2, '0');
  const day = String(localTime.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
