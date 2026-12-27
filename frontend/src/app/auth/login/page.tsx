'use client';

import { useState, useEffect, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getLandingPage } from '@/components/layout/AuthGuard';
import { useAuthStore } from '@/store/auth';
import { Card, CardContent } from '@/components/ui/card';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import {
  KeyRound,
  ArrowRight,
  Delete,
  RotateCcw,
} from 'lucide-react';

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { loginWithPin, selectTenant, user, tenants, currentTenant, loadFromStorage } = useAuthStore();

  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [showTenantSelect, setShowTenantSelect] = useState(false);
  const [branchName, setBranchName] = useState<string>('');
  const logoutReason = searchParams.get('reason');

  useEffect(() => {
    loadFromStorage();
    api.get('/cloud-sync/status')
      .then((res) => {
        if (res.data?.currentShopName) {
          setBranchName(res.data.currentShopName);
        }
      })
      .catch(() => {});
  }, [loadFromStorage]);

  const handleTenantSelect = useCallback(async (tenantId: number) => {
    setLoading(true);
    try {
      await selectTenant(tenantId);
    } catch {
      toast.error('Failed to select business');
    } finally {
      setLoading(false);
    }
  }, [selectTenant]);

  // Handle auto-redirect once logged in
  useEffect(() => {
    if (user && currentTenant) {
      router.push(getLandingPage(currentTenant.role, currentTenant.business_type));
    } else if (user && tenants.length === 1) {
      handleTenantSelect(tenants[0].id);
    } else if (user && tenants.length > 1) {
      setShowTenantSelect(true);
    }
    if (searchParams.get('select_tenant') === 'true' && user) {
      setShowTenantSelect(true);
    }
  }, [user, tenants, currentTenant, router, searchParams, handleTenantSelect]);

  // Submit PIN login (verifies PIN directly with multi-shop auto detection)
  const submitPin = useCallback(async (pinToSubmit: string) => {
    if (pinToSubmit.length !== 4) return;
    setLoading(true);
    try {
      await loginWithPin(pinToSubmit);
      const tenantStr = typeof window !== 'undefined' ? localStorage.getItem('tenant') : null;
      const tenant = tenantStr ? JSON.parse(tenantStr) : null;
      const connectedName = tenant?.business_name || 'POS';
      toast.success(`Signed in to ${connectedName}!`);
    } catch (err: unknown) {
      const error = err as { response?: { data?: { error?: string } } };
      toast.error(error.response?.data?.error || 'Invalid 4-digit PIN');
      setPin('');
    } finally {
      setLoading(false);
    }
  }, [loginWithPin]);

  // Handle number pad button clicks
  const handleKeypadPress = useCallback((val: string) => {
    if (loading) return;
    if (val === 'clear') {
      setPin('');
      return;
    }
    if (val === 'backspace') {
      setPin((prev) => prev.slice(0, -1));
      return;
    }
    setPin((prev) => {
      if (prev.length >= 4) return prev;
      const nextPin = prev + val;
      if (nextPin.length === 4) {
        submitPin(nextPin);
      }
      return nextPin;
    });
  }, [loading, submitPin]);

  // Physical keyboard support for PIN (always active)
  useEffect(() => {
    if (showTenantSelect) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (loading) return;
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleKeypadPress(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleKeypadPress('backspace');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleKeypadPress('clear');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showTenantSelect, loading, handleKeypadPress]);

  if (showTenantSelect) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 px-4">
        <div className="w-full max-w-md">
          <Card className="border-slate-200 shadow-xl">
            <CardContent className="pt-6">
              <h2 className="text-2xl font-bold mb-2">Select Business</h2>
              <p className="text-muted-foreground text-sm mb-6">Choose which business to manage</p>
              <div className="space-y-3">
                {tenants.map((tenant) => (
                  <button
                    key={tenant.id}
                    onClick={() => handleTenantSelect(tenant.id)}
                    disabled={loading}
                    className="w-full text-left p-4 border rounded-xl hover:border-primary hover:bg-primary/5 transition-all group flex items-center justify-between"
                  >
                    <div>
                      <div className="font-semibold group-hover:text-primary text-base">{tenant.business_name}</div>
                      <div className="text-sm text-muted-foreground mt-0.5 capitalize">{tenant.business_type} &middot; {tenant.role}</div>
                    </div>
                    <ArrowRight className="h-5 w-5 text-muted-foreground group-hover:text-primary group-hover:translate-x-1 transition-transform" />
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-screen overflow-hidden flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-4 select-none">
      <div className="w-full max-w-md">
        <Card className="border-slate-800 shadow-2xl overflow-hidden rounded-2xl bg-slate-900/95 text-slate-100 backdrop-blur-md">
          {/* Force-Logout / Suspended Alert Banner */}
          {logoutReason && (
            <div
              className={`mx-5 mt-4 px-3.5 py-2.5 rounded-xl border text-xs font-semibold ${
                logoutReason === 'suspended'
                  ? 'bg-red-500/15 border-red-500/40 text-red-200'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
              }`}
            >
              {logoutReason === 'suspended'
                ? 'Access Suspended: This branch has been paused by the administrator. Please contact support.'
                : 'Session Expired: Your PIN was updated or reset by the administrator. Please sign in again.'}
            </div>
          )}

          {/* Top Brand & Status Bar */}
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl overflow-hidden border border-slate-700/50 flex items-center justify-center bg-slate-900 shadow-sm">
                <img src="/icon-64.png" alt="Sole What" className="h-8 w-8 rounded-lg" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-sm font-black tracking-tight text-white leading-tight">
                    Sole What POS
                  </h1>
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Online
                  </span>
                </div>
                {branchName ? (
                  <p className="text-[11px] text-orange-400 font-medium truncate max-w-[200px]">
                    🏪 {branchName}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Cloud Connected Terminal
                  </p>
                )}
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-600/15 border border-orange-500/30 text-orange-300 text-xs font-bold">
              <KeyRound className="h-3.5 w-3.5" />
              <span>PIN Login</span>
            </span>
          </div>

          <CardContent className="p-6">
            {/* PIN-Only Staff Access */}
            <div className="flex flex-col items-center justify-center space-y-4">
              <div className="text-center">
                <h2 className="text-lg font-bold text-white">Staff PIN Access</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Enter your 4-digit PIN to open the POS terminal
                </p>
              </div>

              {/* 4-Digit PIN Dots Display */}
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 w-full max-w-[240px] flex flex-col items-center justify-center shadow-inner">
                <div className="flex items-center justify-center gap-4 py-1">
                  {[0, 1, 2, 3].map((index) => {
                    const isFilled = pin.length > index;
                    return (
                      <div
                        key={index}
                        className={`w-3.5 h-3.5 rounded-full transition-all duration-150 ${
                          isFilled
                            ? 'bg-orange-500 scale-125 shadow-lg shadow-orange-500/50'
                            : 'bg-slate-800 border border-slate-700'
                        }`}
                      />
                    );
                  })}
                </div>
                <span className="text-[10px] text-slate-500 mt-2 font-mono">
                  {loading ? 'Verifying PIN...' : `${pin.length} / 4 digits`}
                </span>
              </div>

              {/* Ergonomic Touch Numpad */}
              <div className="grid grid-cols-3 gap-2.5 w-full max-w-[250px]">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                  <button
                    key={num}
                    type="button"
                    disabled={loading}
                    onClick={() => handleKeypadPress(String(num))}
                    className="h-12 rounded-xl text-lg font-bold bg-slate-800/80 hover:bg-orange-600 hover:text-white transition-all active:scale-95 text-white border border-slate-700/60 shadow-sm flex items-center justify-center select-none cursor-pointer"
                  >
                    {num}
                  </button>
                ))}

                {/* Clear Button */}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleKeypadPress('clear')}
                  title="Clear (Esc)"
                  className="h-12 rounded-xl text-xs font-bold bg-slate-800/40 hover:bg-rose-950/60 hover:text-rose-400 hover:border-rose-800/60 transition-all active:scale-95 text-slate-400 border border-slate-700/50 flex items-center justify-center select-none cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>

                {/* 0 Button */}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleKeypadPress('0')}
                  className="h-12 rounded-xl text-lg font-bold bg-slate-800/80 hover:bg-orange-600 hover:text-white transition-all active:scale-95 text-white border border-slate-700/60 shadow-sm flex items-center justify-center select-none cursor-pointer"
                >
                  0
                </button>

                {/* Backspace Button */}
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleKeypadPress('backspace')}
                  title="Backspace"
                  className="h-12 rounded-xl text-xs font-bold bg-slate-800/40 hover:bg-amber-950/60 hover:text-amber-400 hover:border-amber-800/60 transition-all active:scale-95 text-slate-400 border border-slate-700/50 flex items-center justify-center select-none cursor-pointer"
                >
                  <Delete className="h-4 w-4" />
                </button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}
