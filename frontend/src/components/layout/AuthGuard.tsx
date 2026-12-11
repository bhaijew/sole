'use client';

import { useEffect, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import api from '@/lib/api';
import toast from 'react-hot-toast';

export function getLandingPage(_role?: string, _businessType?: string): string {
  return '/pos';
}

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, currentTenant, loading, loadFromStorage, logout } = useAuthStore();
  const router = useRouter();
  const pathname = usePathname();
  const forcingLogoutRef = useRef(false);

  useEffect(() => {
    loadFromStorage();
  }, [loadFromStorage]);

  useEffect(() => {
    if (!loading) {
      const hasToken = typeof window !== 'undefined' && !!localStorage.getItem('token');
      if (!user && !hasToken) {
        router.push('/auth/login');
      } else if (!currentTenant && !hasToken) {
        router.push('/auth/login?select_tenant=true');
      } else if (currentTenant && (pathname === '/dashboard' || pathname === '/dashboard/')) {
        router.replace(getLandingPage(currentTenant.role, currentTenant.business_type));
      }
    }
  }, [user, currentTenant, loading, router, pathname]);

  // ── Live Force-Logout & Branch Suspension Guard ──
  // Instant reaction via Electron IPC / WebSocket + 20s polling fallback + window focus check
  useEffect(() => {
    if (loading) return;
    const hasToken = typeof window !== 'undefined' && !!localStorage.getItem('token');
    if (!hasToken) return;

    forcingLogoutRef.current = false;

    const executeForceLogout = (reason: string) => {
      if (forcingLogoutRef.current) return;
      forcingLogoutRef.current = true;
      logout();
      if (reason === 'suspended') {
        toast.error('Branch suspended by administrator. Please contact support.', { duration: 6000 });
      } else {
        toast.error('Session expired — please sign in again with your updated PIN/password.', { duration: 6000 });
      }
      router.replace(`/auth/login?reason=${encodeURIComponent(reason || 'revoked')}`);
    };

    const verifySession = async () => {
      if (forcingLogoutRef.current) return;
      if (typeof window === 'undefined' || !localStorage.getItem('token')) return;
      try {
        const { data } = await api.get('/auth/session-status');
        if (data && data.valid === false) {
          executeForceLogout(data.reason || 'revoked');
        }
      } catch {
        // Ignore transient offline errors
      }
    };

    // 1. Check immediately on mount
    verifySession();

    // 2. Listen for instant Realtime Electron IPC event from Main Process
    const winAny = typeof window !== 'undefined' ? (window as any) : null;
    if (winAny?.electronAPI?.onCloudSyncEvent) {
      winAny.electronAPI.onCloudSyncEvent((evt: any) => {
        if (evt?.event === 'shop-session-revoked') {
          executeForceLogout(evt.reason || 'revoked');
        }
      });
    }

    // 3. Listen for DOM custom event dispatched by CloudSyncStatus WebSocket fallback
    const onDomRevoked = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      executeForceLogout(detail?.reason || 'revoked');
    };
    window.addEventListener('flo:session-revoked', onDomRevoked);

    // 4. Periodic 20s poll + focus/visibility check
    const interval = setInterval(verifySession, 20000);
    const onFocus = () => verifySession();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') verifySession();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener('flo:session-revoked', onDomRevoked);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loading, logout, router]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-slate-900 to-slate-950">
        <div className="flex flex-col items-center gap-5">
          <div className="relative w-20 h-20 flex items-center justify-center">
            {/* Ambient Brand Glow */}
            <div className="absolute inset-0 rounded-2xl bg-orange-500/25 blur-xl animate-pulse" />
            {/* Animated Brand Ring */}
            <div className="absolute inset-0 rounded-2xl border-2 border-orange-500/30 border-t-orange-500 border-r-amber-400 animate-spin" />
            {/* Real SoleWhat Logo Emblem */}
            <div className="relative w-14 h-14 rounded-xl bg-slate-900/90 border border-slate-700/80 shadow-2xl flex items-center justify-center p-2 overflow-hidden">
              <img
                src="/logo.png"
                alt="SoleWhat Logo"
                className="w-full h-full object-contain drop-shadow-[0_2px_8px_rgba(249,115,22,0.4)]"
              />
            </div>
          </div>
          <div className="text-center">
            <p className="text-sm font-black uppercase tracking-widest text-white drop-shadow-sm">SoleWhat</p>
            <p className="text-xs text-orange-400/90 font-medium tracking-wide mt-0.5 flex items-center justify-center gap-1">
              <span>Loading POS</span>
              <span className="inline-flex animate-pulse">...</span>
            </p>
          </div>
        </div>
      </div>
    );
  }

  const hasToken = typeof window !== 'undefined' && !!localStorage.getItem('token');
  if (!user && !hasToken) return null;

  return <>{children}</>;
}
