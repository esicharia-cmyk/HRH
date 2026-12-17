import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { MasterBundle, UserProfile } from '../types/ham';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

interface AuthContextValue {
  user: UserProfile | null;
  masters: MasterBundle;
  settings: Record<string, string>;
  unreadNotifications: number;
  toasts: ToastMessage[];
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
  dismissToast: (id: string) => void;
  loginWithToken: (token: string, user: UserProfile) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  refreshMasters: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshNotificationsCount: () => Promise<void>;
  hasPermission: (module: string, action: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [masters, setMasters] = useState<MasterBundle>({});
  const [settings, setSettings] = useState<Record<string, string>>({
    hospital_name: 'Haria L G Rotary Hospital',
    app_name: 'HAM-GPMS',
    financial_year: '2026-27',
  });
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (type: 'success' | 'error' | 'info', text: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, type, text }]);
      setTimeout(() => dismissToast(id), 4500);
    },
    [dismissToast]
  );

  const refreshMasters = useCallback(async () => {
    try {
      const bundle = await apiRequest<MasterBundle>('/api/masters/bundle');
      setMasters(bundle);
    } catch {
      // handled silently on unauth
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const res = await apiRequest<{ settings: Record<string, string> }>('/api/ops/settings');
      setSettings(res.settings);
    } catch {
      // ignore
    }
  }, []);

  const refreshNotificationsCount = useCallback(async () => {
    try {
      const res = await apiRequest<{ notifications: Array<{ is_read: number }> }>('/api/ops/notifications');
      setUnreadNotifications(res.notifications.filter((n) => Number(n.is_read) === 0).length);
    } catch {
      // ignore
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const res = await apiRequest<{ user: UserProfile }>('/api/auth/me');
    setUser(res.user);
  }, []);

  const loginWithToken = useCallback(
    async (token: string, nextUser: UserProfile) => {
      setAuthToken(token);
      setUser(nextUser);
      await Promise.all([refreshMasters(), refreshSettings(), refreshNotificationsCount()]);
    },
    [refreshMasters, refreshSettings, refreshNotificationsCount]
  );

  const logout = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setMasters({});
    setUnreadNotifications(0);
  }, []);

  const hasPermission = useCallback(
    (module: string, action: string) => {
      if (!user) return false;
      if (user.role_code === 'SUPER_ADMIN') return true;
      const list = user.permissions[module];
      return Array.isArray(list) && list.includes(action);
    },
    [user]
  );

  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      if (!document.hidden) {
        void refreshNotificationsCount();
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [user, refreshNotificationsCount]);

  return (
    <AuthContext.Provider
      value={{
        user,
        masters,
        settings,
        unreadNotifications,
        toasts,
        notify,
        dismissToast,
        loginWithToken,
        logout,
        refreshUser,
        refreshMasters,
        refreshSettings,
        refreshNotificationsCount,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
