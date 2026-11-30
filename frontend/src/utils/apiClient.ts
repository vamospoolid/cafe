import { getAuthToken, getRefreshToken } from './authToken';

type InterceptorHandlers = {
  onTokensUpdated?: (token: string, refreshToken?: string) => void;
  onReadOnly?: (message?: string) => void;
  onSessionExpired?: () => void;
};

let rawFetchRef: typeof window.fetch | null = null;
let installed = false;
let currentHandlers: InterceptorHandlers = {};
let inflightRefresh: Promise<string | null> | null = null;

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function isProtectedApiUrl(url: string): boolean {
  const isApi = url.startsWith('/api/') || url.includes('/api/');
  if (!isApi) return false;
  if (
    url.includes('/api/auth/login') ||
    url.includes('/api/auth/refresh') ||
    url.includes('/api/auth/logout') ||
    url.includes('/api/auth/register-tenant') ||
    url.includes('/api/auth/request-otp') ||
    url.includes('/api/auth/verify-otp') ||
    url.includes('/api/auth/pin-login') ||
    url.includes('/public')
  ) {
    return false;
  }
  return true;
}

async function performTokenRefresh(baseFetch: typeof window.fetch): Promise<string | null> {
  if (inflightRefresh) return inflightRefresh;

  const refreshToken = getRefreshToken();
  if (!refreshToken) return null;

  inflightRefresh = (async () => {
    try {
      const res = await baseFetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken })
      });
      if (!res.ok) {
        return null;
      }
      const data = await res.json();
      if (data?.token) {
        localStorage.setItem('pos_token', data.token);
        if (data.refreshToken) {
          localStorage.setItem('pos_refresh_token', data.refreshToken);
        }
        currentHandlers.onTokensUpdated?.(data.token, data.refreshToken);
        return String(data.token);
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export function installGlobalApiInterceptor(handlers: InterceptorHandlers) {
  currentHandlers = handlers;
  if (installed || typeof window === 'undefined') return;

  rawFetchRef = window.fetch.bind(window);
  installed = true;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const baseFetch = rawFetchRef!;
    const url = resolveUrl(input);

    if (!isProtectedApiUrl(url)) {
      return baseFetch(input, init);
    }

    const token = getAuthToken();
    if (token === 'standalone_offline_token') {
      return baseFetch(input, init);
    }

    const response = await baseFetch(input, init);

    if (response.status === 402) {
      try {
        const cloned = response.clone();
        const body = await cloned.json();
        if (body?.code === 'SUBSCRIPTION_EXPIRED_READ_ONLY') {
          currentHandlers.onReadOnly?.(body?.error);
          window.dispatchEvent(new CustomEvent('pos:subscription-readonly', { detail: body }));
        }
      } catch {
        // Ignore parse errors on non-JSON 402 responses
      }
      return response;
    }

    const alreadyRetried = Boolean((init as any)?._retried);
    if (response.status === 401 && !alreadyRetried && getRefreshToken()) {
      const newToken = await performTokenRefresh(baseFetch);
      if (newToken) {
        const nextHeaders = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        nextHeaders.set('Authorization', `Bearer ${newToken}`);
        const retryInit: RequestInit & { _retried?: boolean } = {
          ...init,
          headers: nextHeaders,
          _retried: true
        };
        return baseFetch(input, retryInit);
      } else {
        currentHandlers.onSessionExpired?.();
      }
    }

    return response;
  };
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = getAuthToken();
  const headers = new Headers(init?.headers);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers });
}
