"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { User, UserRole } from "@/types/models";
import {
  ApiError,
  clearStoredAuth,
  getCachedUser,
  getStoredToken,
  setStoredToken,
} from "@/lib/api/client";
import { getMe, login as apiLogin, logout as apiLogout, updateUserAvatar } from "@/lib/api/auth";
import { getSupabase } from "@/lib/supabase";

interface AuthContextType {
  user: User | null;
  token: string | null;
  role: UserRole | undefined;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, pass: string) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  updateAvatar: (avatarUrl: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const refreshUser = async () => {
    try {
      const currentUser = await getMe();
      setToken(getStoredToken());
      setUser(currentUser);
    } catch (err) {
      const isAuthFailure =
        err instanceof ApiError && (err.status === 401 || err.status === 403);
      const cached = getCachedUser<User>();
      const existingToken = getStoredToken();

      if (!isAuthFailure && existingToken && cached?.email) {
        setToken(existingToken);
        setUser(cached);
      } else {
        clearStoredAuth();
        setUser(null);
        setToken(null);
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    refreshUser();

    const supabase = getSupabase();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (
        (event === "TOKEN_REFRESHED" ||
          event === "SIGNED_IN" ||
          event === "USER_UPDATED") &&
        session?.access_token
      ) {
        setStoredToken(session.access_token);
        setToken(session.access_token);
      } else if (event === "SIGNED_OUT") {
        clearStoredAuth();
        setUser(null);
        setToken(null);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const login = async (email: string, pass: string) => {
    setIsLoading(true);
    try {
      const res = await apiLogin(email, pass);
      const currentUser = await getMe();
      setToken(getStoredToken() || res.access_token);
      setUser(currentUser);
    } finally {
      setIsLoading(false);
    }
  };

  const logout = () => {
    apiLogout();
    clearStoredAuth();
    setUser(null);
    setToken(null);
  };

  const updateAvatar = async (avatarUrl: string) => {
    setUser((prev) => (prev ? { ...prev, avatar_url: avatarUrl } : prev));
    await updateUserAvatar(avatarUrl);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        role: user?.role,
        isLoading,
        isAuthenticated: !!user,
        login,
        logout,
        refreshUser,
        updateAvatar,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
