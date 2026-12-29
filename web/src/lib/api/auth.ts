import { getSupabase } from "@/lib/supabase";
import {
  ApiError,
  apiFetch,
  clearStoredAuth,
  getCachedUser,
  getStoredToken,
  isJwtExpiringSoon,
  refreshAccessToken,
  setCachedUser,
  setStoredToken,
} from "./client";
import { LoginResponse } from "@/types/api";
import type { User, UserRole } from "@/types/models";

export async function login(email: string, password: string): Promise<LoginResponse> {
  const inputEmail = email.trim().toLowerCase();
  const supabase = getSupabase();
  const adminNotificationEmail = (
    process.env.ADMIN_NOTIFICATION_EMAIL ||
    process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
    "world.usman.business@gmail.com"
  ).toLowerCase();

  // Support typing "admin" as shortcut by mapping only to verified admin accounts
  const candidateEmails =
    inputEmail === "admin"
      ? [adminNotificationEmail, "231560@students.au.edu.pk"]
      : [inputEmail];

  let lastAuthError: any = null;

  for (const candidate of candidateEmails) {
    try {
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: candidate,
        password,
      });

      if (!authError && authData.session && authData.user) {
        const user = authData.user;
        const normEmail = (user.email || candidate).toLowerCase();

        // 1. Authoritative check: database public.users table
        let role: UserRole | undefined = undefined;
        try {
          const { data: row } = await supabase
            .from("users")
            .select("role")
            .eq("email", normEmail)
            .single();
          if (row?.role) {
            role = row.role as UserRole;
          }
        } catch {
          // ignore table query error
        }

        // 2. Default fallback to admin for primary operator if not set in database
        if (!role && normEmail === adminNotificationEmail) {
          role = "admin";
        }

        // 3. Metadata fallback
        if (!role) {
          role = (user.app_metadata?.role || user.user_metadata?.role || "engineer") as UserRole;
        }

        const token = authData.session.access_token;
        setStoredToken(token);

        return {
          access_token: token,
          token_type: "bearer",
          role: role || "engineer",
          user_id: user.id,
          email: normEmail,
        };
      }

      if (authError) {
        lastAuthError = authError;
      }
    } catch (err: any) {
      if (err && err.message && !err.message.includes("fetch")) {
        lastAuthError = err;
      }
    }
  }

  // 2. Secondary: REST API endpoint (if backend is running)
  try {
    const data = await apiFetch<LoginResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: candidateEmails[0], password }),
    });
    setStoredToken(data.access_token);
    return data;
  } catch (apiErr: any) {
    throw new Error(lastAuthError?.message || "Invalid email or password. Only registered Supabase users may sign in.");
  }
}

export async function getMe(): Promise<User> {
  let token = getStoredToken();
  const supabase = getSupabase();
  const adminNotificationEmail = (
    process.env.ADMIN_NOTIFICATION_EMAIL ||
    process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
    "world.usman.business@gmail.com"
  ).toLowerCase();

  // 1. Primary: Native Supabase Auth session (auto-refresh if access token is missing or near expiry)
  try {
    let authUser: any = null;

    const { data: sessionData } = await supabase.auth.getSession();
    let activeSession = sessionData?.session ?? null;

    if (
      activeSession &&
      activeSession.expires_at &&
      activeSession.expires_at * 1000 <= Date.now() + 60_000
    ) {
      const freshToken = await refreshAccessToken();
      if (freshToken) {
        const { data: updatedSession } = await supabase.auth.getSession();
        activeSession = updatedSession?.session ?? activeSession;
      }
    } else if (!activeSession && (!token || isJwtExpiringSoon(token))) {
      const freshToken = await refreshAccessToken();
      if (freshToken) {
        token = freshToken;
        const { data: updatedSession } = await supabase.auth.getSession();
        activeSession = updatedSession?.session ?? null;
      }
    }

    if (activeSession?.access_token) {
      token = activeSession.access_token;
      setStoredToken(token);
      authUser = activeSession.user;
    } else if (token) {
      const { data, error } = await supabase.auth.getUser(token);
      if (!error && data?.user) {
        authUser = data.user;
      }
    }

    if (authUser && authUser.email) {
      const normEmail = authUser.email.toLowerCase();
      let role: UserRole | undefined = undefined;
      let avatarUrl = (authUser.user_metadata?.avatar_url || authUser.user_metadata?.picture) as string | undefined;

      // Check database row (authoritative source)
      try {
        const { data: row } = await supabase
          .from("users")
          .select("role, avatar_url")
          .eq("email", normEmail)
          .single();
        if (row) {
          if (row.role) role = row.role as UserRole;
          if (row.avatar_url != null) avatarUrl = row.avatar_url;
        }
      } catch {
        // Ignored if table not accessible
      }

      // Check configured admin email as default fallback if not set in database
      if (!role && normEmail === adminNotificationEmail) {
        role = "admin";
      }

      if (!role) {
        role = (authUser.app_metadata?.role || authUser.user_metadata?.role || "engineer") as UserRole;
      }

      // Check localStorage for offline/cached avatar
      if (avatarUrl == null && typeof window !== "undefined") {
        avatarUrl =
          localStorage.getItem(`pcb_avatar_${authUser.id}`) ||
          localStorage.getItem(`pcb_avatar_${normEmail}`) ||
          localStorage.getItem("pcb_current_avatar") ||
          undefined;
      }

      const resolvedUser: User = {
        id: authUser.id,
        email: normEmail,
        role: role || "engineer",
        is_active: true,
        created_at: authUser.created_at,
        avatar_url: avatarUrl || null,
      };
      setCachedUser(resolvedUser);
      return resolvedUser;
    }
  } catch {
    // Continue to fallback
  }

  if (!token) {
    throw new ApiError("Not authenticated", 401);
  }

  // 2. Try backend API (supports non-expiring backend HS256 JWTs)
  try {
    const apiUser = await apiFetch<User>("/auth/me");
    setCachedUser(apiUser);
    return apiUser;
  } catch (err: any) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }

    // 3. Fallback: Decode session token if locally signed session
    if (token.startsWith("pcb_session_")) {
      try {
        const payload = JSON.parse(atob(token.replace("pcb_session_", "")));
        if (payload.exp && Date.now() > payload.exp) {
          throw new ApiError("Session expired", 401);
        }
        const localAvatar = typeof window !== "undefined"
          ? (localStorage.getItem(`pcb_avatar_${payload.id}`) ||
             localStorage.getItem(`pcb_avatar_${payload.email}`) ||
             localStorage.getItem("pcb_current_avatar") || null)
          : null;
        const localUser: User = {
          id: payload.id,
          email: payload.email,
          role: payload.role,
          is_active: true,
          created_at: new Date().toISOString(),
          avatar_url: localAvatar,
        };
        setCachedUser(localUser);
        return localUser;
      } catch {
        throw new ApiError("Invalid session", 401);
      }
    }

    // Preserve session across transient network/backend outages using cached profile
    const cached = getCachedUser<User>();
    if (cached && cached.email) {
      return cached;
    }

    throw new ApiError("Session expired. Please sign in again.", 401);
  }
}

export async function logout(): Promise<void> {
  try {
    const supabase = getSupabase();
    await supabase.auth.signOut();
  } catch {
    // ignore
  }
  clearStoredAuth();
  if (typeof window !== "undefined") {
    window.location.href = "/login";
  }
}

const PRODUCTION_SITE_URL = "https://pcb-fault-detection-system.vercel.app";

export function getAppUrl(): string {
  // 1. Explicit env var if set and not pointing to localhost
  const envUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (envUrl && !envUrl.includes("localhost") && !envUrl.includes("127.0.0.1")) {
    return envUrl.replace(/\/+$/, "");
  }

  // 2. Client window origin if on deployed non-localhost domain
  if (typeof window !== "undefined" && window.location.origin) {
    const origin = window.location.origin;
    if (!origin.includes("localhost") && !origin.includes("127.0.0.1")) {
      return origin.replace(/\/+$/, "");
    }
  }

  // 3. Fallback to production deployed URL
  return PRODUCTION_SITE_URL;
}

/**
 * Initiates the Forgot Password recovery flow via Supabase Auth.
 * Supabase sends an email containing a secure password reset link pointing to /reset-password
 * on the deployed site (https://pcb-fault-detection-system.vercel.app).
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const normEmail = email.trim().toLowerCase();
  if (!normEmail) {
    throw new Error("Please enter your registered email address.");
  }

  const supabase = getSupabase();
  const appUrl = getAppUrl();
  const redirectTo = `${appUrl}/reset-password`;

  const { error } = await supabase.auth.resetPasswordForEmail(normEmail, {
    redirectTo,
  });

  if (error) {
    throw new Error(error.message || "Failed to send password reset email.");
  }
}


/**
 * Updates the user's password using Supabase Auth.
 * Enforces strong password requirements.
 */
export async function updateUserPassword(newPassword: string): Promise<void> {
  if (!newPassword) {
    throw new Error("Password is required.");
  }

  // Validate strong password requirements
  const { checkPasswordStrength } = await import("@/lib/utils/password");
  const check = checkPasswordStrength(newPassword);
  if (!check.isValid) {
    throw new Error(check.errorMessage || "Password does not meet strong password requirements.");
  }

  const supabase = getSupabase();
  const { data, error } = await supabase.auth.updateUser({
    password: newPassword,
  });

  if (error) {
    throw new Error(error.message || "Failed to update password.");
  }
}

/**
 * Updates the user's profile picture across Supabase Auth user_metadata,
 * public.users table, and browser cache.
 */
export async function updateUserAvatar(avatarUrl: string): Promise<string> {
  if (typeof window !== "undefined") {
    localStorage.setItem("pcb_current_avatar", avatarUrl);
  }

  const supabase = getSupabase();
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      if (typeof window !== "undefined") {
        localStorage.setItem(`pcb_avatar_${user.id}`, avatarUrl);
        if (user.email) {
          localStorage.setItem(`pcb_avatar_${user.email}`, avatarUrl);
        }
      }

      // Update Supabase Auth user_metadata
      // Only store short URLs in auth user_metadata to avoid bloating the JWT past header limits
      if (!avatarUrl.startsWith("data:") && avatarUrl.length < 1024) {
        await supabase.auth.updateUser({
          data: { avatar_url: avatarUrl },
        });
      }

      // Attempt updating public.users table as well
      try {
        await supabase
          .from("users")
          .update({ avatar_url: avatarUrl })
          .eq("id", user.id);
      } catch {
        // Ignored if column doesn't exist
      }
    }
  } catch (err) {
    console.warn("Could not sync avatar to Supabase metadata:", err);
  }

  return avatarUrl;
}


