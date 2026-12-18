import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatINR } from '../lib/format';

interface DashboardData {
  kpis: {
    totalAssets: number;
    fixedAssets: number;
    tangibleAssets: number;
    intangibleAssets: number;
    totalInward: number;
    totalOutward: number;
    assetsOutside: number;
    pendingReturnQty: number;
    overdueReturnQty: number;
    assetsUnderRepair: number;
    pendingApprovals: number;
    monthlyMovements: number;
    totalRepairExpenses: number;
  };
  charts: {
    monthlyMovementChart: Array<{ month: string; outward: number; inward: number }>;
    deptDistribution: Array<{ name: string; assets: number; value: number }>;
    categoryDistribution: Array<{ name: string; count: number }>;
    vendorOutstanding: Array<{ name: string; pending_qty: number }>;
    repairStatusChart: Array<{ name: string; count: number }>;
  };
}

const CHART_COLORS = ['#0F2342', '#0D9488', '#2563EB', '#D97706', '#475569', '#0891B2', '#64748B', '#16A34A'];

function shortLabel(val: unknown, max = 14): string {
  const s = String(val ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function DashboardView({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DashboardData>('/api/ops/dashboard/summary');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-80 bg-white border border-slate-200 rounded-lg animate-pulse" />
          <div className="h-80 bg-white border border-slate-200 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 text-sm text-red-800">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
          <span>{error}</span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2342] rounded-lg inline-flex items-center gap-1.5 shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const { kpis, charts } = data;

  const kpiCards = [
    { label: 'Total Registered Assets', value: kpis.totalAssets, sub: 'All classifications', tab: 'assets' },
    { label: 'Fixed Assets', value: kpis.fixedAssets, sub: 'Medical, IT & Plant', tab: 'assets' },
    { label: 'Tangible Assets', value: kpis.tangibleAssets, sub: 'Portable & Instruments', tab: 'assets' },
    { label: 'Intangible Assets', value: kpis.intangibleAssets, sub: 'Software Licenses', tab: 'assets' },
    { label: 'Total Inward Units', value: kpis.totalInward, sub: 'Verified receipts', tab: 'inward' },
    { label: 'Total Outward Units', value: kpis.totalOutward, sub: 'Dispatched from gate', tab: 'outward' },
    { label: 'Assets Outside Hospital', value: kpis.assetsOutside, sub: 'Active external custody', tab: 'returns' },
    {
      label: 'Pending Return Qty',
      value: kpis.pendingReturnQty,
      sub: 'Awaiting inward return',
      tab: 'returns',
      tone: kpis.pendingReturnQty > 0 ? 'amber' : 'neutral',
    },
    {
      label: 'Overdue Return Qty',
      value: kpis.overdueReturnQty,
      sub: 'Past expected return date',
      tab: 'returns',
      tone: kpis.overdueReturnQty > 0 ? 'red' : 'neutral',
    },
    { label: 'Assets Under Repair', value: kpis.assetsUnderRepair, sub: 'Active repair tickets', tab: 'repairs' },
    {
      label: 'Pending Approvals',
      value: kpis.pendingApprovals,
      sub: 'Awaiting workflow sign-off',
      tab: 'approvals',
      tone: kpis.pendingApprovals > 0 ? 'blue' : 'neutral',
    },
    { label: 'Monthly Movements', value: kpis.monthlyMovements, sub: 'Inward + Outward passes', tab: 'reports' },
    { label: 'Repair Expenses', value: formatINR(kpis.totalRepairExpenses), sub: 'Estimated & actual', tab: 'repairs', isMoney: true },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-[#0F2342]">Returnable Items &amp; Hospital Asset Dashboard</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live return reconciliation, overdue accountability &amp; asset overview · Haria L G Rotary Hospital · Asia/Kolkata
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('non_returnable')}
            className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            Non-Returnable Dashboard <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('returns')}
            className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            Return Tracker <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh Live Metrics
          </button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
        {kpiCards.map((card) => {
          const valColor =
            card.tone === 'red'
              ? 'text-[#DC2626]'
              : card.tone === 'amber'
                ? 'text-[#D97706]'
                : card.tone === 'blue'
                  ? 'text-[#2563EB]'
                  : 'text-[#0F2342]';
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => onNavigate(card.tab)}
              className="flex flex-col justify-between text-left bg-white border border-slate-200 hover:border-[#0D9488] rounded-lg p-4 transition-colors min-w-0 overflow-hidden"
            >
              <p className="text-xs font-medium text-slate-500 leading-snug">{card.label}</p>
              <p
                className={`font-bold mt-2 tabular-nums break-words leading-tight ${
                  card.isMoney ? 'text-xl' : 'text-2xl'
                } ${valColor}`}
              >
                {card.value}
              </p>
              <p className="text-[11px] text-slate-400 mt-2 leading-snug">{card.sub}</p>
            </button>
          );
        })}
      </div>

      {/* Charts Row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0 overflow-hidden">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Monthly Inward vs Outward Units</h3>
            <p className="text-xs text-slate-500">Quantity dispatched vs accepted returns by month</p>
          </div>
          {charts.monthlyMovementChart.length === 0 ? (
            <div className="h-[270px] flex items-center justify-center text-xs text-slate-400">
              No monthly movement history yet
            </div>
          ) : (
            <div className="h-[270px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.monthlyMovementChart} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="outward" name="Outward Qty" fill="#0F2342" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="inward" name="Inward Accepted" fill="#0D9488" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0 overflow-hidden">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Department-Wise Asset Distribution</h3>
            <p className="text-xs text-slate-500">Registered asset count across hospital departments</p>
          </div>
          {charts.deptDistribution.length === 0 ? (
            <div className="h-[270px] flex items-center justify-center text-xs text-slate-400">
              No department asset records found
            </div>
          ) : (
            <div className="h-[270px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.deptDistribution} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="name"
                    interval={0}
                    angle={-25}
                    textAnchor="end"
                    height={56}
                    tickFormatter={(v) => shortLabel(v, 13)}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="assets" name="Assets" fill="#0D9488" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Charts Row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0 overflow-hidden">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Category-Wise Distribution</h3>
            <p className="text-xs text-slate-500">Asset records per master category</p>
          </div>
          {charts.categoryDistribution.length === 0 ? (
            <div className="h-[250px] flex items-center justify-center text-xs text-slate-400">
              No categorized assets yet
            </div>
          ) : (
            <div className="flex flex-col flex-1 justify-between">
              <div className="h-[185px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={charts.categoryDistribution}
                      dataKey="count"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={42}
                      outerRadius={72}
                      paddingAngle={2}
                    >
                      {charts.categoryDistribution.map((_, idx) => (
                        <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                {charts.categoryDistribution.map((cat, idx) => (
                  <div key={cat.name} className="flex items-center justify-between gap-2 min-w-0">
                    <span className="flex items-center gap-1.5 min-w-0 text-slate-600">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }}
                      />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-[#0F2342] shrink-0">{cat.count}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0 overflow-hidden">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Vendor-Wise Outstanding Assets</h3>
            <p className="text-xs text-slate-500">Pending return units currently with external vendors</p>
          </div>
          {charts.vendorOutstanding.length === 0 ? (
            <div className="h-[250px] flex items-center justify-center text-xs text-slate-400">
              Zero pending vendor returns
            </div>
          ) : (
            <div className="h-[250px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.vendorOutstanding} layout="vertical" margin={{ top: 8, right: 18, left: 4, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={110}
                    tickFormatter={(v) => shortLabel(v, 16)}
                    tick={{ fontSize: 10, fill: '#475569' }}
                  />
                  <Tooltip />
                  <Bar dataKey="pending_qty" name="Pending Qty" fill="#D97706" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0 overflow-hidden">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Repair Status Breakdown</h3>
            <p className="text-xs text-slate-500">Active &amp; historical biomedical/IT repair tickets</p>
          </div>
          {charts.repairStatusChart.length === 0 ? (
            <div className="h-[250px] flex items-center justify-center text-xs text-slate-400">No repair tickets logged</div>
          ) : (
            <div className="h-[250px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.repairStatusChart} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="name"
                    interval={0}
                    angle={-20}
                    textAnchor="end"
                    height={52}
                    tickFormatter={(v) => shortLabel(v, 14)}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" name="Tickets" fill="#0F2342" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
