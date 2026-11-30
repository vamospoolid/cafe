export function getAuthToken(): string | null {
  return (
    localStorage.getItem('pos_token') ||
    localStorage.getItem('token') ||
    localStorage.getItem('staff_token') ||
    sessionStorage.getItem('token')
  );
}

export function getRefreshToken(): string | null {
  return localStorage.getItem('pos_refresh_token');
}

export function getAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  return {
    ...(extra || {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}
