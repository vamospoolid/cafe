/**
 * Frontend HTML/SVG escaping and safe external URL helpers (Tahap 4 XSS & Tabnabbing Hardening).
 */

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] || ch);
}

const SAFE_CSS_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[\d.\s,%/-]+\s*\)|[a-zA-Z]{1,25})$/;

export function escapeCssColor(value: unknown, fallback = '#000000'): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw && SAFE_CSS_COLOR_RE.test(raw)) {
    return raw;
  }
  return fallback;
}

export function isSafeExternalUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  // Reject protocol-relative URLs (e.g. //evil.com) and control characters
  if (trimmed.startsWith('//') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }

  // Allow safe internal relative paths starting with a single slash
  if (trimmed.startsWith('/')) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function safeOpenExternalUrl(
  rawUrl: unknown,
  target: string = '_blank',
  extraFeatures?: string
): Window | null {
  if (typeof rawUrl !== 'string' || !isSafeExternalUrl(rawUrl)) {
    console.warn('[Security] Blocked unsafe external URL:', rawUrl);
    return null;
  }

  const trimmed = rawUrl.trim();
  const baseFeatures = extraFeatures
    ? `${extraFeatures},noopener,noreferrer`
    : 'noopener,noreferrer';

  const win = window.open(trimmed, target, baseFeatures);
  if (win) {
    try {
      win.opener = null;
    } catch {
      // Cross-origin windows may throw on opener assignment; noopener already protects
    }
  }
  return win;
}
