import { getSupabase } from "@/lib/supabase";
import { MAX_SUPABASE_ACCESS_TOKEN_LENGTH } from "@/lib/auth/tokenSize";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const TOKEN_STORAGE_KEY = "pcb_access_token";
const CACHED_USER_STORAGE_KEY = "pcb_cached_user";

export class ApiError extends Error {
  status: number;
  data: any;

  constructor(message: string, status: number, data?: any) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function getCachedUser<T = any>(): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CACHED_USER_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function setCachedUser(user: unknown | null): void {
  if (typeof window === "undefined") return;
  if (user) {
    try {
      localStorage.setItem(CACHED_USER_STORAGE_KEY, JSON.stringify(user));
    } catch {
      // Ignore storage quota errors
    }
  } else {
    localStorage.removeItem(CACHED_USER_STORAGE_KEY);
  }
}

export function clearStoredAuth(): void {
  setStoredToken(null);
  setCachedUser(null);
}

export async function sameOriginApiFetch<T>(endpoint: string, options: { signal?: AbortSignal } = {}, _retried = false): Promise<T> {
  // Supabase owns the refresh token and rotates access tokens in its own storage.
  // Never let the duplicate pcb_access_token cache override that authoritative session.
  const token = await refreshAccessToken();
  options.signal?.throwIfAborted();
  if (!token) {
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      clearStoredAuth();
      window.location.href = "/login?expired=1";
    }
    throw new ApiError("Session expired. Please sign in again.", 401);
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_token: token }),
    cache: "no-store",
    signal: options.signal,
  });
  if (response.status === 401) {
    if (!_retried) {
      const refreshed = await refreshAccessToken(true);
      if (refreshed) {
        return sameOriginApiFetch<T>(endpoint, options, true);
      }
    }
    if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      clearStoredAuth();
      window.location.href = "/login?expired=1";
    }
    throw new ApiError("Session expired. Please sign in again.", 401);
  }
  let body: any;
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (!response.ok) {
    throw new ApiError(body.error || body.detail || `Request failed (${response.status}).`, response.status, body);
  }
  return body as T;
}

export function isJwtExpiringSoon(token: string, bufferMs = 60_000): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    if (typeof payload?.exp === "number") {
      return payload.exp * 1000 <= Date.now() + bufferMs;
    }
    return false;
  } catch {
    return false;
  }
}

let refreshPromise: Promise<string | null> | null = null;

/**
 * Attempts to obtain a fresh access token from Supabase's persisted session/refresh token.
 * Deduplicates concurrent refresh calls across parallel requests.
 */
export async function refreshAccessToken(forceRefresh = false): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const supabase = getSupabase();
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) return null;
      const current = sessionData?.session;
      if (
        !forceRefresh &&
        current?.access_token &&
        current.access_token.length <= MAX_SUPABASE_ACCESS_TOKEN_LENGTH &&
        (!current.expires_at || current.expires_at * 1000 > Date.now() + 60_000)
      ) {
        setStoredToken(current.access_token);
        return current.access_token;
      }

      const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError) return null;
      const nextToken = refreshed?.session?.access_token || null;
      if (nextToken) {
        setStoredToken(nextToken);
        return nextToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function apiFetch<T>(
  endpoint: string,
  options: RequestInit = {},
  _retried = false
): Promise<T> {
  let token = getStoredToken();
  if (!endpoint.startsWith("/auth/login") && (!token || isJwtExpiringSoon(token))) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      token = refreshed;
    }
  }

  const headers = new Headers(options.headers || {});

  if (!headers.has("Content-Type") && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const url = endpoint.startsWith("http") ? endpoint : `${API_BASE_URL}${endpoint}`;

  try {
    const res = await fetch(url, {
      ...options,
      headers,
    });

    if (res.status === 401) {
      if (!_retried && !endpoint.startsWith("/auth/login")) {
        const refreshed = await refreshAccessToken(true);
        if (refreshed && refreshed !== token) {
          const retryHeaders = new Headers(options.headers || {});
          if (!retryHeaders.has("Content-Type") && !(options.body instanceof FormData)) {
            retryHeaders.set("Content-Type", "application/json");
          }
          retryHeaders.set("Authorization", `Bearer ${refreshed}`);
          return apiFetch<T>(endpoint, { ...options, headers: retryHeaders }, true);
        }
      }

      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
        clearStoredAuth();
        window.location.href = "/login?expired=1";
      }
      throw new ApiError("Session expired. Please sign in again.", 401);
    }

    if (res.status === 403) {
      throw new ApiError("You do not have permission to perform this action.", 403);
    }

    if (res.status === 404) {
      throw new ApiError("The requested resource was not found.", 404);
    }

    if (!res.ok) {
      let errorDetail = "Server error occurred.";
      try {
        const errorJson = await res.json();
        errorDetail = errorJson.detail || errorDetail;
      } catch {
        // Fallback to generic message
      }
      throw new ApiError(errorDetail, res.status);
    }

    // Check for empty body or download
    const contentType = res.headers.get("content-type");
    if (contentType && contentType.includes("application/json")) {
      return (await res.json()) as T;
    }
    return (await res.text()) as unknown as T;
  } catch (error: any) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(
      "Unable to connect to PCB-Vision backend service. Ensure API server is running.",
      0
    );
  }
}
