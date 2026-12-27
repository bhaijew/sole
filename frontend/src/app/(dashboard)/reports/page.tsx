'use client';

import { useState, useEffect, useCallback } from 'react';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/auth';
import {
  Banknote,
  Smartphone,
  Wallet,
  Printer,
  Lock,
  RefreshCw,
  Calendar,
  TrendingUp,
  CheckCircle2,
  XCircle,
  UtensilsCrossed,
  Package,
  Truck,
  History,
  WifiOff,
  Clock,
  Receipt,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ClosingOrderRow {
  id: number;
  order_number: string;
  type: string;
  payment_method: string;
  payment_group: 'cash' | 'cod' | 'online' | 'already_paid';
  status: string;
  total: number;
  delivery_fee: number;
  customer_name: string;
  customer_phone: string;
  created_at: string;
}

interface SavedClosing {
  id: number;
  business_date: string;
  shift_start: string;
  shift_end: string;
  closed_by: string;
  total_orders: number;
  cancelled_orders: number;
  cash_orders: number;
  cash_total: number;
  cod_orders: number;
  cod_total: number;
  online_orders: number;
  online_total: number;
  already_paid_orders: number;
  already_paid_total: number;
  net_total: number;
  notes?: string | null;
  created_at: string;
}

interface DailyClosingReport {
  businessName: string;
  businessDate: string;
  mode: 'shift' | 'today' | 'date';
  shiftStart: string | null;
  lastClosingAt: string | null;
  totalOrders: number;
  cancelledOrders: number;
  cancelledTotal: number;
  cashOrders: number;
  cashTotal: number;
  codOrders: number;
  codTotal: number;
  totalCashHand: number;
  onlineOrders: number;
  onlineTotal: number;
  alreadyPaidOrders: number;
  alreadyPaidTotal: number;
  totalDigital: number;
  dineInOrders: number;
  dineInTotal: number;
  takeawayOrders: number;
  takeawayTotal: number;
  deliveryOrders: number;
  deliveryTotal: number;
  deliveryFees: number;
  discounts: number;
  netTotal: number;
  topItems: { product_name: string; qty: number; revenue: number }[];
  orders: ClosingOrderRow[];
  closings: SavedClosing[];
}

export default function OfflineReportsClosingPage() {
  const { user, currentTenant } = useAuthStore();
  const currency = currentTenant?.currency === 'THB' ? '฿' : currentTenant?.currency === 'INR' ? '₹' : 'Rs ';

  const [mode, setMode] = useState<'shift' | 'today' | 'date'>('shift');
  const [selectedDate, setSelectedDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [report, setReport] = useState<DailyClosingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [reprintingId, setReprintingId] = useState<number | null>(null);

  // Close Shift Modal
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closingNote, setClosingNote] = useState('');
  const [printOnClose, setPrintOnClose] = useState(true);
  const [closingNow, setClosingNow] = useState(false);

  const [activeTab, setActiveTab] = useState<'overview' | 'orders' | 'history'>('overview');

  const fetchReport = useCallback(async (targetMode = mode, targetDate = selectedDate) => {
    setLoading(true);
    try {
      const qs =
        targetMode === 'date'
          ? `/reports/daily-closing?mode=date&date=${encodeURIComponent(targetDate)}`
          : `/reports/daily-closing?mode=${targetMode}`;
      const res = await api.get(qs);
      if (res.data?.success && res.data?.report) {
        setReport(res.data.report);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Could not load offline daily report');
    } finally {
      setLoading(false);
    }
  }, [mode, selectedDate]);

  useEffect(() => {
    fetchReport(mode, selectedDate);
  }, [mode, selectedDate, fetchReport]);

  const handlePrintCurrentReport = async () => {
    setPrinting(true);
    try {
      const res = await api.post('/reports/daily-closing/print', {
        mode,
        date: mode === 'date' ? selectedDate : undefined,
      });
      if (res.data?.success) {
        toast.success('🖨️ Daily Report slip printed!');
      } else {
        toast.error(res.data?.error || 'Failed to print report slip');
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Printer error — check Settings → Printing');
    } finally {
      setPrinting(false);
    }
  };

  const handleReprintHistory = async (closingId: number) => {
    setReprintingId(closingId);
    try {
      const res = await api.post('/reports/daily-closing/print', { closingId });
      if (res.data?.success) {
        toast.success('🖨️ Closing slip reprinted!');
      } else {
        toast.error(res.data?.error || 'Failed to reprint closing slip');
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Printer error');
    } finally {
      setReprintingId(null);
    }
  };

  const handleConfirmDailyClose = async () => {
    setClosingNow(true);
    try {
      const res = await api.post('/reports/daily-closing/close', {
        closedBy: user?.name || 'Cashier',
        notes: closingNote.trim(),
        printSlip: printOnClose,
      });
      if (res.data?.success) {
        toast.success(
          res.data.printed
            ? '✅ Daily Closing saved offline & slip printed!'
            : '✅ Daily Closing saved offline! New shift started at Rs 0.'
        );
        setShowCloseModal(false);
        setClosingNote('');
        setMode('shift');
        await fetchReport('shift', selectedDate);
      } else {
        toast.error(res.data?.error || 'Failed to close daily shift');
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Error completing daily closing');
    } finally {
      setClosingNow(false);
    }
  };

  const fmt = (n?: number) => `${currency}${Math.round(Number(n) || 0).toLocaleString()}`;
  const avgOrder = report && report.totalOrders > 0 ? Math.round(report.netTotal / report.totalOrders) : 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-gray-50/70 space-y-5">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-gray-200/80 shadow-xs">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
              Daily Closing &amp; Reports
            </h1>
            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
              <WifiOff size={11} /> 100% Offline Ready
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {report?.businessName || currentTenant?.business_name || 'POS Terminal'} &bull; Cash vs Online Sales Breakdown &amp; Offline Shift Closing
            {report?.lastClosingAt && (
              <span className="ml-2 text-gray-600 font-semibold">
                &bull; Last Closed: {new Date(report.lastClosingAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })}
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fetchReport(mode, selectedDate)}
            disabled={loading}
            className="gap-1.5 font-bold"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handlePrintCurrentReport}
            disabled={printing || !report}
            className="gap-1.5 font-bold border-slate-300"
          >
            <Printer size={14} />
            {printing ? 'Printing...' : 'Print Summary Slip'}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowCloseModal(true)}
            disabled={loading || !report}
            className="gap-1.5 font-black bg-orange-600 hover:bg-orange-700 text-white shadow-sm"
          >
            <Lock size={14} />
            Close Daily Shift
          </Button>
        </div>
      </div>

      {/* Period Filter & Sub-Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 bg-white p-1 rounded-xl border border-gray-200 shadow-2xs w-fit">
          <button
            type="button"
            onClick={() => setMode('shift')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              mode === 'shift' ? 'bg-orange-600 text-white shadow-xs' : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Current Shift
          </button>
          <button
            type="button"
            onClick={() => setMode('today')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              mode === 'today' ? 'bg-orange-600 text-white shadow-xs' : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Full Today
          </button>
          <button
            type="button"
            onClick={() => setMode('date')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1 ${
              mode === 'date' ? 'bg-orange-600 text-white shadow-xs' : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Calendar size={12} /> By Date
          </button>
          {mode === 'date' && (
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="ml-1 px-2 py-1 text-xs font-bold border border-gray-200 rounded-lg bg-gray-50 outline-none focus:ring-2 focus:ring-orange-500"
            />
          )}
        </div>

        <div className="inline-flex items-center gap-1 bg-white p-1 rounded-xl border border-gray-200 shadow-2xs w-fit">
          {(
            [
              { id: 'overview', label: 'Summary & Items', icon: TrendingUp },
              { id: 'orders', label: `Orders (${report?.orders.length || 0})`, icon: Receipt },
              { id: 'history', label: `Closing History (${report?.closings.length || 0})`, icon: History },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === t.id ? 'bg-slate-900 text-white shadow-xs' : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <t.icon size={13} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 4 Key KPI Cards — Cash vs Online Highlighted Clearly */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Cash Sales Card */}
        <div className="bg-gradient-to-br from-emerald-600 to-green-700 text-white rounded-2xl p-5 shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-100">
              💵 Cash Sales
            </span>
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center">
              <Banknote size={20} />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight">
            {fmt(report?.totalCashHand)}
          </div>
          <div className="text-xs text-emerald-100 mt-1.5 flex items-center justify-between">
            <span>Counter Cash: {fmt(report?.cashTotal)} ({report?.cashOrders || 0})</span>
            {(report?.codOrders || 0) > 0 && (
              <span className="font-bold">COD: {fmt(report?.codTotal)} ({report?.codOrders})</span>
            )}
          </div>
        </div>

        {/* Online / Digital Sales Card */}
        <div className="bg-gradient-to-br from-blue-600 to-indigo-700 text-white rounded-2xl p-5 shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-blue-100">
              📱 Online / Digital
            </span>
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center">
              <Smartphone size={20} />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight">
            {fmt(report?.totalDigital)}
          </div>
          <div className="text-xs text-blue-100 mt-1.5 flex items-center justify-between">
            <span>Online: {fmt(report?.onlineTotal)} ({report?.onlineOrders || 0})</span>
            {(report?.alreadyPaidOrders || 0) > 0 && (
              <span className="font-bold">Adv Paid: {fmt(report?.alreadyPaidTotal)} ({report?.alreadyPaidOrders})</span>
            )}
          </div>
        </div>

        {/* Grand Net Total Card */}
        <div className="bg-white rounded-2xl p-5 border-2 border-orange-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-orange-700">
              💰 Total Net Sales
            </span>
            <div className="w-9 h-9 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center">
              <Wallet size={20} />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-black text-gray-900 mt-2 tracking-tight">
            {fmt(report?.netTotal)}
          </div>
          <div className="text-xs text-gray-500 mt-1.5 flex items-center justify-between font-semibold">
            <span>{report?.totalOrders || 0} Active Orders</span>
            <span>Avg: {fmt(avgOrder)}</span>
          </div>
        </div>

        {/* Delivery & Cancelled Card */}
        <div className="bg-white rounded-2xl p-5 border border-gray-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-gray-500">
              🛵 Delivery &amp; Cancelled
            </span>
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
              <Truck size={20} />
            </div>
          </div>
          <div className="text-2xl sm:text-3xl font-black text-gray-900 mt-2 tracking-tight">
            {fmt(report?.deliveryFees)}
          </div>
          <div className="text-xs text-gray-500 mt-1.5 flex items-center justify-between font-semibold">
            <span>Delivery Fees Collected</span>
            <span className="text-red-600">
              Cancelled: {report?.cancelledOrders || 0} ({fmt(report?.cancelledTotal)})
            </span>
          </div>
        </div>
      </div>

      {/* TAB 1: Overview — Order Types & Top Items */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Order Type Breakdown */}
          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs space-y-4">
            <h2 className="text-sm font-black text-gray-900 uppercase tracking-wider">
              Order Type Breakdown
            </h2>
            <div className="space-y-3">
              {[
                { label: 'Dine-In Orders', icon: UtensilsCrossed, count: report?.dineInOrders || 0, total: report?.dineInTotal || 0, color: 'bg-amber-100 text-amber-700' },
                { label: 'Takeaway Orders', icon: Package, count: report?.takeawayOrders || 0, total: report?.takeawayTotal || 0, color: 'bg-blue-100 text-blue-700' },
                { label: 'Delivery Orders', icon: Truck, count: report?.deliveryOrders || 0, total: report?.deliveryTotal || 0, color: 'bg-emerald-100 text-emerald-700' },
              ].map((row) => {
                const pct = report && report.netTotal > 0 ? Math.round((row.total / report.netTotal) * 100) : 0;
                return (
                  <div key={row.label} className="p-3.5 rounded-xl bg-gray-50 border border-gray-100">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2.5">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${row.color}`}>
                          <row.icon size={16} />
                        </div>
                        <div>
                          <div className="text-sm font-bold text-gray-900">{row.label}</div>
                          <div className="text-[11px] text-gray-500 font-medium">{row.count} orders ({pct}%)</div>
                        </div>
                      </div>
                      <div className="text-base font-black text-gray-900">{fmt(row.total)}</div>
                    </div>
                    <div className="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                      <div className="h-full bg-orange-500 rounded-full transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Top Selling Items */}
          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
            <h2 className="text-sm font-black text-gray-900 uppercase tracking-wider mb-4">
              Top Selling Items (This Period)
            </h2>
            {!report || report.topItems.length === 0 ? (
              <div className="py-10 text-center text-sm text-gray-400 font-medium">
                No items sold in this shift yet.
              </div>
            ) : (
              <div className="divide-y divide-gray-100 max-h-[340px] overflow-y-auto pr-1">
                {report.topItems.map((it, idx) => (
                  <div key={idx} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-6 h-6 rounded-md bg-orange-50 text-orange-700 font-black text-xs flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <span className="font-bold text-gray-900 truncate">{it.product_name}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                        x{it.qty}
                      </span>
                      <span className="font-black text-gray-900 w-20 text-right">{fmt(it.revenue)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Orders Breakdown List */}
      {activeTab === 'orders' && (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 uppercase font-extrabold">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Payment</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {!report || report.orders.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-gray-400 font-medium">
                      No orders found for this period.
                    </td>
                  </tr>
                ) : (
                  report.orders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-gray-50/70">
                      <td className="px-4 py-3 font-extrabold text-gray-900">{ord.order_number}</td>
                      <td className="px-4 py-3 text-gray-500">
                        {new Date(ord.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}
                      </td>
                      <td className="px-4 py-3 capitalize font-semibold text-gray-700">{(ord.type || 'takeaway').replace('_', ' ')}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                            ord.payment_group === 'online'
                              ? 'bg-blue-100 text-blue-700'
                              : ord.payment_group === 'already_paid'
                              ? 'bg-purple-100 text-purple-700'
                              : ord.payment_group === 'cod'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {ord.payment_group === 'online'
                            ? '📱 Online'
                            : ord.payment_group === 'already_paid'
                            ? '✅ Already Paid'
                            : ord.payment_group === 'cod'
                            ? '🛵 COD'
                            : '💵 Cash'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-bold capitalize ${
                            ord.status === 'cancelled' ? 'text-red-600' : 'text-emerald-700'
                          }`}
                        >
                          {ord.status === 'cancelled' ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                          {ord.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-black text-gray-900">{fmt(ord.total)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Past Daily Closings History */}
      {activeTab === 'history' && (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 uppercase font-extrabold">
                <tr>
                  <th className="px-4 py-3">Closing Date &amp; Time</th>
                  <th className="px-4 py-3">Closed By</th>
                  <th className="px-4 py-3 text-right">Orders</th>
                  <th className="px-4 py-3 text-right">💵 Cash</th>
                  <th className="px-4 py-3 text-right">📱 Online</th>
                  <th className="px-4 py-3 text-right">Total Sales</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {!report || report.closings.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-gray-400 font-medium">
                      No daily closings saved yet. Click &quot;Close Daily Shift&quot; at the end of the day.
                    </td>
                  </tr>
                ) : (
                  report.closings.map((c) => (
                    <tr key={c.id} className="hover:bg-gray-50/70">
                      <td className="px-4 py-3">
                        <div className="font-extrabold text-gray-900">{c.business_date}</div>
                        <div className="text-[10px] text-gray-500 flex items-center gap-1">
                          <Clock size={10} />
                          {new Date(c.shift_end || c.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })}
                        </div>
                        {c.notes && <div className="text-[10px] text-amber-700 font-semibold mt-0.5">Note: {c.notes}</div>}
                      </td>
                      <td className="px-4 py-3 font-semibold text-gray-700">{c.closed_by || 'Cashier'}</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-700">{c.total_orders}</td>
                      <td className="px-4 py-3 text-right font-extrabold text-emerald-700">
                        {fmt((Number(c.cash_total) || 0) + (Number(c.cod_total) || 0))}
                      </td>
                      <td className="px-4 py-3 text-right font-extrabold text-blue-700">
                        {fmt((Number(c.online_total) || 0) + (Number(c.already_paid_total) || 0))}
                      </td>
                      <td className="px-4 py-3 text-right font-black text-gray-900">{fmt(c.net_total)}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleReprintHistory(c.id)}
                          disabled={reprintingId === c.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] disabled:opacity-50 cursor-pointer"
                        >
                          <Printer size={12} />
                          {reprintingId === c.id ? 'Printing...' : 'Reprint'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Close Daily Shift Confirmation Modal */}
      {showCloseModal && report && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => !closingNow && setShowCloseModal(false)}>
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl border border-gray-200 overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 bg-gradient-to-r from-orange-600 to-red-600 text-white">
              <h3 className="text-lg font-black flex items-center gap-2">
                <Lock size={18} /> Confirm Daily Shift Closing
              </h3>
              <p className="text-xs text-orange-100 mt-0.5">
                Saves closing permanently in local offline POS database and resets shift counter to Rs 0.
              </p>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-emerald-700 font-bold">💵 Cash Total</div>
                  <div className="text-lg font-black text-emerald-900">{fmt(report.totalCashHand)}</div>
                </div>
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                  <div className="text-blue-700 font-bold">📱 Online Total</div>
                  <div className="text-lg font-black text-blue-900">{fmt(report.totalDigital)}</div>
                </div>
                <div className="col-span-2 p-3 rounded-xl bg-orange-50 border border-orange-200 flex items-center justify-between">
                  <span className="font-extrabold text-orange-900">Grand Total ({report.totalOrders} Orders)</span>
                  <span className="text-xl font-black text-orange-700">{fmt(report.netTotal)}</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Closing Note (Optional)</label>
                <input
                  type="text"
                  value={closingNote}
                  onChange={(e) => setClosingNote(e.target.value)}
                  placeholder="e.g. Cash handed over to owner, drawer verified"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={printOnClose}
                  onChange={(e) => setPrintOnClose(e.target.checked)}
                  className="w-4 h-4 rounded text-orange-600 focus:ring-orange-500"
                />
                <span>🖨️ Print Thermal Daily Closing Slip automatically</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setShowCloseModal(false)} disabled={closingNow}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleConfirmDailyClose}
                  disabled={closingNow}
                  className="bg-orange-600 hover:bg-orange-700 text-white font-black"
                >
                  {closingNow ? 'Closing Shift...' : 'Confirm & Close Shift'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
