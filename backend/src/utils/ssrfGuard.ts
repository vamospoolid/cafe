import dns from 'dns';
import net from 'net';

export const MAPS_ALLOWED_HOSTNAMES = new Set([
  'maps.google.com',
  'www.google.com',
  'google.com',
  'maps.app.goo.gl',
  'goo.gl'
]);

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, cloud-metadata, or reserved range.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = String(ip || '').trim().toLowerCase();
  if (!cleanIp) return true;

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (cleanIp.startsWith('::ffff:')) {
    const mappedV4 = cleanIp.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
  }

  if (net.isIPv4(cleanIp)) {
    const parts = cleanIp.split('.').map(Number);
    if (parts.length !== 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(cleanIp)) {
    if (cleanIp === '::' || cleanIp === '::1') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true; // fc00::/7 ULA
    if (cleanIp.startsWith('fe8') || cleanIp.startsWith('fe9') || cleanIp.startsWith('fea') || cleanIp.startsWith('feb')) return true; // fe80::/10 link-local
    if (cleanIp.startsWith('ff')) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}

/**
 * Validates that a URL is an HTTPS/HTTP Google Maps allowlisted URL and does not
 * resolve to any private/loopback/metadata IP address (SSRF defense).
 */
export async function validateMapsUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const err: any = new Error('Format URL Google Maps tidak valid.');
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    const err: any = new Error('Protokol URL tidak diizinkan. Hanya HTTPS/HTTP Google Maps yang didukung.');
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  if (parsed.username || parsed.password) {
    const err: any = new Error('URL tidak boleh mengandung kredensial.');
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname) !== 0 || !MAPS_ALLOWED_HOSTNAMES.has(hostname)) {
    const err: any = new Error(
      `Host "${hostname}" tidak diizinkan. Hanya tautan resmi Google Maps (maps.google.com, www.google.com, maps.app.goo.gl, goo.gl) yang diperbolehkan.`
    );
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  // DNS resolution check: pastikan tidak ada record yang mengarah ke IP internal/loopback/metadata
  try {
    const records = await dns.promises.lookup(hostname, { all: true });
    if (!records || records.length === 0) {
      const err: any = new Error('Host Google Maps tidak dapat diresolusi.');
      err.statusCode = 400;
      err.code = 'SSRF_BLOCKED_URL';
      throw err;
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        const err: any = new Error('Akses ke alamat IP internal/privat diblokir demi keamanan SSRF.');
        err.statusCode = 400;
        err.code = 'SSRF_BLOCKED_URL';
        throw err;
      }
    }
  } catch (dnsErr: any) {
    if (dnsErr?.statusCode) throw dnsErr;
    const err: any = new Error('Gagal memverifikasi DNS tujuan Google Maps.');
    err.statusCode = 400;
    err.code = 'SSRF_BLOCKED_URL';
    throw err;
  }

  return parsed;
}

/**
 * Safely fetches an allowlisted Google Maps URL by validating EVERY redirect hop
 * and enforcing a strict 5-second timeout.
 */
export async function safeFetchMapsUrl(
  rawUrl: string,
  maxRedirects: number = 5
): Promise<{ finalUrl: string; htmlContent: string }> {
  let currentUrl = rawUrl;
  let hops = 0;

  while (hops <= maxRedirects) {
    const validated = await validateMapsUrl(currentUrl);
    const response = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { finalUrl: validated.toString(), htmlContent: '' };
      }
      currentUrl = new URL(location, validated.toString()).toString();
      hops++;
      continue;
    }

    const htmlContent = await response.text();
    return { finalUrl: validated.toString(), htmlContent };
  }

  const err: any = new Error('Terlalu banyak redirect pada tautan Google Maps.');
  err.statusCode = 400;
  err.code = 'TOO_MANY_REDIRECTS';
  throw err;
}
