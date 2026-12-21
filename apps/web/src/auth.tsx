import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, getToken, setToken, setUnauthorizedHandler } from './api/client';
import { connectSocket, disconnectSocket } from './api/socket';
import { setLocale, storedLocale } from './i18n';
import type { Role, User } from './api/types';

type AuthState = { user: User | null; loading: boolean; login: (email: string, password: string) => Promise<User>; logout: () => void };
const Ctx = createContext<AuthState | null>(null);

export const homeFor = (role: Role) => (role === 'buyer' ? '/rfqs' : role === 'manager' ? '/approvals' : '/invitations');

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(!!getToken());

  const logout = useCallback(() => {
    setToken(null);
    disconnectSocket();
    qc.clear();
    setUser(null);
  }, [qc]);

  const adopt = useCallback((u: User) => {
    setUser(u);
    if (!storedLocale()) void setLocale(u.locale);
    connectSocket();
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (!getToken()) return;
    api<User>('/auth/me').then(adopt).catch(() => setToken(null)).finally(() => setLoading(false));
  }, [adopt, logout]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api<{ token: string; user: User }>('/auth/login', { method: 'POST', body: { email, password } });
    setToken(res.token);
    adopt(res.user);
    return res.user;
  }, [adopt]);

  const value = useMemo(() => ({ user, loading, login, logout }), [user, loading, login, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
