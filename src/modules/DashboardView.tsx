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
import { ArrowRight, RefreshCw } from 'lucide-react';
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

export function DashboardView({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const res = await apiRequest<DashboardData>('/api/ops/dashboard/summary');
      setData(res);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-80 bg-white border border-slate-200 rounded-lg animate-pulse" />
          <div className="h-80 bg-white border border-slate-200 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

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
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Hospital Asset &amp; Gate Pass Overview</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Live operational accountability · Haria L G Rotary Hospital · Timezone: Asia/Kolkata
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onNavigate('returns')}
            className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            Return Tracker <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={load}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh Live Metrics
          </button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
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
              onClick={() => onNavigate(card.tab)}
              className="text-left bg-white border border-slate-200 hover:border-[#0D9488] rounded-lg p-4 transition-colors"
            >
              <p className="text-xs font-medium text-slate-500 truncate">{card.label}</p>
              <p className={`text-2xl font-bold mt-1.5 tabular-nums ${valColor}`}>{card.value}</p>
              <p className="text-[11px] text-slate-400 mt-1 truncate">{card.sub}</p>
            </button>
          );
        })}
      </div>

      {/* Charts Row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-[#0F2342]">Monthly Inward vs Outward Units</h3>
            <p className="text-xs text-slate-500">Quantity dispatched vs accepted returns by month</p>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.monthlyMovementChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="outward" name="Outward Qty" fill="#0F2342" radius={[4, 4, 0, 0]} />
                <Bar dataKey="inward" name="Inward Accepted" fill="#0D9488" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-[#0F2342]">Department-Wise Asset Distribution</h3>
            <p className="text-xs text-slate-500">Registered asset count across hospital departments</p>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.deptDistribution}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="assets" name="Assets" fill="#0D9488" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Charts Row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-[#0F2342]">Category-Wise Distribution</h3>
            <p className="text-xs text-slate-500">Asset records per master category</p>
          </div>
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={charts.categoryDistribution}
                  dataKey="count"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={45}
                  outerRadius={78}
                  paddingAngle={2}
                >
                  {charts.categoryDistribution.map((_, idx) => (
                    <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-[#0F2342]">Vendor-Wise Outstanding Assets</h3>
            <p className="text-xs text-slate-500">Pending return units currently with external vendors</p>
          </div>
          {charts.vendorOutstanding.length === 0 ? (
            <div className="h-60 flex items-center justify-center text-xs text-slate-400">
              Zero pending vendor returns
            </div>
          ) : (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.vendorOutstanding} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis type="category" dataKey="name" width={135} tick={{ fontSize: 10, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="pending_qty" name="Pending Qty" fill="#D97706" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-[#0F2342]">Repair Status Breakdown</h3>
            <p className="text-xs text-slate-500">Active &amp; historical biomedical/IT repair tickets</p>
          </div>
          {charts.repairStatusChart.length === 0 ? (
            <div className="h-60 flex items-center justify-center text-xs text-slate-400">No repair tickets logged</div>
          ) : (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.repairStatusChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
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
