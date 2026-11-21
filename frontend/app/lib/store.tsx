"use client";

import {
  fetchMe,
  loginRequest,
  logoutRequest,
  refreshSessionRequest,
  signupRequest,
  type GqlUser,
} from "@/lib/graphql-client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

interface AppState {
  user: GqlUser | null;
  isAuthenticated: boolean;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  setUser: (user: GqlUser | null) => void;
  refreshUser: () => Promise<void>;
  signup: (input: { email: string; password: string; name?: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AppContext = createContext<AppState | undefined>(undefined);

export function AppStateProvider({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [user, setUser] = useState<GqlUser | null>(null);
  const [loading, setLoading] = useState(true);

  const hydrateSession = useCallback(async () => {
    try {
      const response = await fetchMe();
      setUser(response.me);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(hydrateSession);
  }, [hydrateSession]);


  async function login(email: string, password: string) {
    const response = await loginRequest({ email, password });
    setUser(response.login.user);
  }

  async function signup(input: { email: string; password: string; name?: string }) {
    const response = await signupRequest(input);
    setUser(response.register.user);
  }

  async function logout() {
    try {
      await logoutRequest();
    } finally {
      setUser(null);
    }
  }

  const refreshSession = useCallback(async () => {
    await refreshSessionRequest();
    await hydrateSession();
  }, [hydrateSession]);

  const value = useMemo<AppState>(
    () => ({
      user,
      setUser,
      refreshUser: refreshSession,
      isAuthenticated: Boolean(user),
      loading,
      login,
      logout,
      signup,
      refreshSession,
    }),
    [loading, refreshSession, user],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used within AppStateProvider");
  }

  return context;
}
