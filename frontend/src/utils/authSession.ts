import { Employee } from '../types';

export const TOKEN_STORAGE_KEY = 'amanda_auth_token';
export const USER_STORAGE_KEY = 'farmasalud_user';
export const UNAUTHORIZED_EVENT = 'farmacia:unauthorized';

let interceptorInstalled = false;

export function getAuthToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function getStoredUser(): Employee | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setAuthSession(token: string, user: Employee) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    if (user) localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } catch {}
}

export function clearAuthSession() {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(USER_STORAGE_KEY);
  } catch {}
}

function isSameOriginApiUrl(input: RequestInfo | URL): string | null {
  let rawUrl = '';
  if (typeof input === 'string') rawUrl = input;
  else if (input instanceof URL) rawUrl = input.toString();
  else if (input && typeof input.url === 'string') rawUrl = input.url;

  if (rawUrl.startsWith('/api/')) return rawUrl;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/')) {
      return parsed.pathname;
    }
  } catch {}
  return null;
}

export function installAuthFetchInterceptor() {
  if (interceptorInstalled || typeof window === 'undefined') return;
  interceptorInstalled = true;

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const apiPath = isSameOriginApiUrl(input);
    if (!apiPath) {
      return originalFetch(input, init);
    }

    const token = getAuthToken();
    const nextInit: RequestInit = { ...(init || {}) };
    const headers = new Headers(
      nextInit.headers || (input instanceof Request ? input.headers : undefined)
    );

    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    nextInit.headers = headers;

    const response = await originalFetch(input, nextInit);

    if (
      response.status === 401 &&
      apiPath !== '/api/auth/login' &&
      apiPath !== '/api/auth/me' &&
      apiPath !== '/api/store/catalog'
    ) {
      clearAuthSession();
      window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    }

    return response;
  };
}
