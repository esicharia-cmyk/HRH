import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { exportTableToPDF, exportToCSV, exportToExcel } from '../lib/exportUtils';
import { formatDateDDMMYYYY, formatINR } from '../lib/format';
import type { NonReturnableDashboardData } from '../types/ham';

const CHART_COLORS = ['#0F2342', '#0D9488', '#D97706', '#2563EB', '#64748B', '#0891B2', '#DC2626', '#16A34A'];

function shortLabel(val: unknown, max = 14): string {
  const s = String(val ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

type SortField = 'outward_date' | 'pass_number' | 'asset_name' | 'department_name' | 'quantity_outward' | 'estimated_value';

export function NonReturnableDashboardView({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const { masters, notify } = useAuth();
  const [data, setData] = useState<NonReturnableDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [purpose, setPurpose] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');

  // Sorting & Pagination
  const [sortField, setSortField] = useState<SortField>('outward_date');
  const [sortAsc, setSortAsc] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 15;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        fromDate,
        toDate,
        departmentId,
        categoryId,
        vendorId,
        purpose,
        status,
        search,
      });
      const res = await apiRequest<NonReturnableDashboardData>(`/api/ops/dashboard/non-returnable?${qs.toString()}`);
      setData(res);
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Non-Returnable dashboard metrics.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [fromDate, toDate, departmentId, categoryId, vendorId, purpose, status]);

  const sortedRegister = useMemo(() => {
    const rows = [...(data?.register || [])];
    const q = search.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) =>
          [
            r.pass_number,
            r.asset_code,
            r.asset_name,
            r.serial_number,
            r.department_name,
            r.vendor_name,
            r.destination_name,
            r.purpose_name,
            r.non_returnable_reason,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : rows;

    filtered.sort((a, b) => {
      const va = a[sortField];
      const vb = b[sortField];
      let cmp = 0;
      if (typeof va === 'number' && typeof vb === 'number') {
        cmp = va - vb;
      } else {
        cmp = String(va ?? '').localeCompare(String(vb ?? ''));
      }
      return sortAsc ? cmp : -cmp;
    });
    return filtered;
  }, [data?.register, search, sortField, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(sortedRegister.length / pageSize));
  const pagedRows = sortedRegister.slice((page - 1) * pageSize, page * pageSize);

  function toggleSort(field: SortField) {
    if (sortField === field) setSortAsc(!sortAsc);
    else {
      setSortField(field);
      setSortAsc(field !== 'outward_date');
    }
  }

  const exportColumns = [
    { header: 'Gate Pass No', key: 'pass_number', width: 20 },
    { header: 'Outward Date', key: 'outward_date_fmt', width: 15 },
    { header: 'Department', key: 'department_name', width: 20 },
    { header: 'Asset Code', key: 'asset_code', width: 16 },
    { header: 'Item / Asset Name', key: 'asset_name', width: 28 },
    { header: 'Serial Number', key: 'serial_number', width: 18 },
    { header: 'Qty', key: 'qty_display', width: 14 },
    { header: 'Purpose', key: 'purpose_name', width: 22 },
    { header: 'Recipient / Vendor', key: 'recipient', width: 26 },
    { header: 'Reason', key: 'non_returnable_reason', width: 28 },
    { header: 'Estimated Value (INR)', key: 'estimated_value', width: 18 },
    { header: 'Book Value (INR)', key: 'book_value', width: 18 },
    { header: 'Approval Status', key: 'approval_status', width: 22 },
    { header: 'Lifecycle Status', key: 'lifecycle_status', width: 22 },
  ];

  const exportRows = useMemo(
    () =>
      sortedRegister.map((r) => ({
        ...r,
        asset_code: r.asset_code || 'Consumable',
        serial_number: r.serial_number || '—',
        outward_date_fmt: formatDateDDMMYYYY(r.outward_date),
        qty_display: `${r.quantity_outward} ${r.unit}`,
        recipient: r.vendor_name || r.destination_name,
        non_returnable_reason: r.non_returnable_reason || '—',
      })),
    [sortedRegister]
  );

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
          <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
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
          className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2342] rounded-lg inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Retry
        </button>
      </div>
    );
  }

  if (!data) return null;
  const { kpis, charts } = data;

  const kpiCards = [
    { label: 'Non-Returnable Movements', value: kpis.totalMovements, sub: 'Dispatched gate passes', tone: 'navy' },
    { label: 'Dispatched Line Items', value: kpis.totalDispatchedItems, sub: 'Permanent item movements', tone: 'navy' },
    { label: 'Total Dispatched Qty', value: kpis.totalDispatchedQty, sub: 'Units permanently moved out', tone: 'teal' },
    {
      label: 'Pending Approval Passes',
      value: kpis.pendingApprovalCount,
      sub: 'Awaiting governance sign-off',
      tone: kpis.pendingApprovalCount > 0 ? 'blue' : 'navy',
    },
    {
      label: 'Approved Pending Gate Exit',
      value: kpis.approvedPendingDispatchCount,
      sub: 'Ready at Security Gate',
      tone: kpis.approvedPendingDispatchCount > 0 ? 'amber' : 'navy',
    },
    { label: 'Total Estimated Value', value: formatINR(kpis.totalEstimatedValue), sub: 'Dispatched permanent items', isMoney: true, tone: 'navy' },
    { label: 'Total Book Value', value: formatINR(kpis.totalBookValue), sub: 'Asset register valuation', isMoney: true, tone: 'navy' },
    { label: 'Consumables Issued Qty', value: kpis.consumablesIssuedQty, sub: 'Cartridges & clinical consumables', tone: 'teal' },
    { label: 'Disposed / Scrapped / Written Off', value: kpis.disposedScrappedQty, sub: 'Condemned & e-waste units', tone: 'red' },
    { label: 'Donated / Sold / Exchanged Qty', value: kpis.donatedQty + kpis.soldExchangedQty, sub: `Donated ${kpis.donatedQty} · Sold/Exch ${kpis.soldExchangedQty}`, tone: 'navy' },
  ];

  const nonRetPurposes = [
    'Consumable Supply',
    'Permanent Transfer',
    'Donation',
    'Sale',
    'Scrap',
    'Disposal',
    'Write-off',
    'Replacement Exchange',
    'Permanent External Movement',
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-[#0F2342]">Non-Returnable Items Dashboard</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Dedicated permanent outward, disposal, scrap, donation, sale, and consumable governance · Excluded from return reminders &amp; overdue tracking
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('outward')}
            className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            Outward Gate Passes <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            12 Non-Returnable Reports <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 no-print">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg"
            title="From Date"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg"
            title="To Date"
          />
          <select
            value={departmentId}
            onChange={(e) => setDepartmentId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Departments</option>
            {(masters.departments || []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Categories</option>
            {(masters.asset_categories || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            value={vendorId}
            onChange={(e) => setVendorId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Vendors / Recipients</option>
            {(masters.vendors || []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <select
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Purposes</option>
            {nonRetPurposes.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Statuses</option>
            <option value="Pending Approval">Pending Approval</option>
            <option value="In Review">In Review</option>
            <option value="Approved">Approved (Awaiting Gate)</option>
            <option value="Approved & Dispatched">Approved &amp; Dispatched</option>
            <option value="Rejected">Rejected</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
              setDepartmentId('');
              setCategoryId('');
              setVendorId('');
              setPurpose('');
              setStatus('');
              setSearch('');
            }}
            className="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 text-slate-600"
          >
            Reset Filters
          </button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {kpiCards.map((card) => {
          const valColor =
            card.tone === 'red'
              ? 'text-[#DC2626]'
              : card.tone === 'amber'
                ? 'text-[#D97706]'
                : card.tone === 'blue'
                  ? 'text-[#2563EB]'
                  : card.tone === 'teal'
                    ? 'text-[#0D9488]'
                    : 'text-[#0F2342]';
          return (
            <div
              key={card.label}
              className="flex flex-col justify-between bg-white border border-slate-200 rounded-lg p-4 min-w-0 overflow-hidden"
            >
              <p className="text-xs font-medium text-slate-500 leading-snug">{card.label}</p>
              <p className={`font-bold mt-2 tabular-nums leading-tight ${card.isMoney ? 'text-xl' : 'text-2xl'} ${valColor}`}>
                {card.value}
              </p>
              <p className="text-[11px] text-slate-400 mt-2 leading-snug">{card.sub}</p>
            </div>
          );
        })}
      </div>

      {/* Summary Highlight Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <span className="text-slate-500 font-medium">Top Requesting Department</span>
          <strong className="text-[#0F2342] font-bold">{kpis.topDepartment}</strong>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <span className="text-slate-500 font-medium">Top Vendor / Recipient</span>
          <strong className="text-[#0F2342] font-bold truncate max-w-[200px]">{kpis.topVendor}</strong>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between">
          <span className="text-slate-500 font-medium">Current Month Passes</span>
          <strong className="text-[#0D9488] font-bold tabular-nums">{kpis.monthlyMovements} pass(es)</strong>
        </div>
      </div>

      {/* Charts Row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Monthly Non-Returnable Movement Trend</h3>
            <p className="text-xs text-slate-500">Permanent outward unit quantities and line items by month</p>
          </div>
          {charts.monthlyTrend.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-slate-400">
              No non-returnable movement data yet
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={charts.monthlyTrend} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="qty" name="Total Qty" stroke="#0F2342" strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="items" name="Line Items" stroke="#0D9488" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Department-Wise Non-Returnable Movements</h3>
            <p className="text-xs text-slate-500">Permanent outward quantities across hospital departments</p>
          </div>
          {charts.departmentDistribution.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-slate-400">
              No department non-returnable records found
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.departmentDistribution} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="name"
                    interval={0}
                    angle={-22}
                    textAnchor="end"
                    height={54}
                    tickFormatter={(v) => shortLabel(v, 14)}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="qty" name="Non-Returnable Qty" fill="#0F2342" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Charts Row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Purpose Breakdown</h3>
            <p className="text-xs text-slate-500">Consumable Supply, Scrap, Disposal, Donation, Sale &amp; Write-off</p>
          </div>
          {charts.purposeBreakdown.length === 0 ? (
            <div className="h-[250px] flex items-center justify-center text-xs text-slate-400">
              No purpose breakdown available
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={charts.purposeBreakdown}
                      dataKey="qty"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={45}
                      outerRadius={78}
                      paddingAngle={2}
                    >
                      {charts.purposeBreakdown.map((_, idx) => (
                        <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-1.5 text-xs">
                {charts.purposeBreakdown.map((p, idx) => (
                  <div key={p.name} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-slate-600 truncate">
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }} />
                      <span className="truncate">{p.name}</span>
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-[#0F2342] shrink-0">{p.qty}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Vendor / Recipient Distribution</h3>
            <p className="text-xs text-slate-500">Top external recipients receiving permanent outward items</p>
          </div>
          {charts.vendorDistribution.length === 0 ? (
            <div className="h-[250px] flex items-center justify-center text-xs text-slate-400">
              No vendor recipient data yet
            </div>
          ) : (
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.vendorDistribution} layout="vertical" margin={{ top: 8, right: 18, left: 6, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={120}
                    tickFormatter={(v) => shortLabel(v, 18)}
                    tick={{ fontSize: 10, fill: '#475569' }}
                  />
                  <Tooltip />
                  <Bar dataKey="qty" name="Dispatched Qty" fill="#0D9488" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Charts Row 3 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Category-Wise Non-Returnable Breakdown</h3>
            <p className="text-xs text-slate-500">Quantity moved out by asset category or consumable class</p>
          </div>
          {charts.categoryBreakdown.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-xs text-slate-400">No category data available</div>
          ) : (
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.categoryBreakdown} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tickFormatter={(v) => shortLabel(v, 14)} tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="qty" name="Qty" fill="#D97706" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col min-w-0">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-[#0F2342]">Approval &amp; Gate Dispatch Status</h3>
            <p className="text-xs text-slate-500">Governance stage breakdown across non-returnable line items</p>
          </div>
          {charts.statusBreakdown.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-xs text-slate-400">No approval data available</div>
          ) : (
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.statusBreakdown} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tickFormatter={(v) => shortLabel(v, 18)} tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" name="Line Items" fill="#2563EB" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Searchable, Sortable, Paginated Non-Returnable Items Register */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#0F2342]">Non-Returnable Items Register ({sortedRegister.length})</h3>
            <p className="text-[11px] text-slate-500">
              Complete permanent outward movement ledger preserving original asset records and audit history
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 no-print">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search pass, asset, vendor, reason..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg w-56"
              />
            </div>

            <button
              type="button"
              disabled={exportRows.length === 0}
              onClick={async () => {
                await exportToExcel('non-returnable-register.xlsx', 'Non-Returnable', exportColumns, exportRows);
                notify('success', 'Non-Returnable Excel exported.');
              }}
              className="px-2.5 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#16A34A]" /> Excel
            </button>
            <button
              type="button"
              disabled={exportRows.length === 0}
              onClick={() => {
                exportTableToPDF(
                  'non-returnable-register.pdf',
                  'Non-Returnable Items Register',
                  `${exportRows.length} permanent movement items`,
                  exportColumns,
                  exportRows
                );
                notify('success', 'Non-Returnable PDF exported.');
              }}
              className="px-2.5 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <FileText className="w-3.5 h-3.5 text-[#DC2626]" /> PDF
            </button>
            <button
              type="button"
              disabled={exportRows.length === 0}
              onClick={() => {
                exportToCSV('non-returnable-register.csv', exportColumns, exportRows);
                notify('success', 'Non-Returnable CSV exported.');
              }}
              className="px-2.5 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-2.5 py-1.5 text-xs font-semibold bg-[#0F2342] text-white rounded-lg inline-flex items-center gap-1"
            >
              <Printer className="w-3.5 h-3.5" /> Print
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-3">
                  <button type="button" onClick={() => toggleSort('pass_number')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Pass No <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button type="button" onClick={() => toggleSort('outward_date')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Date <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button type="button" onClick={() => toggleSort('department_name')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Department <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button type="button" onClick={() => toggleSort('asset_name')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Item / Asset <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Purpose &amp; Reason</th>
                <th className="py-2.5 px-3">Recipient / Vendor</th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => toggleSort('quantity_outward')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Qty <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => toggleSort('estimated_value')} className="inline-flex items-center gap-1 hover:text-[#0F2342]">
                    Est / Book Value <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Lifecycle Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    No Non-Returnable item movements match your filters.
                  </td>
                </tr>
              ) : (
                pagedRows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono font-semibold text-[#0F2342] whitespace-nowrap">
                      {r.pass_number}
                      {r.has_returnable && (
                        <div className="text-[10px] font-sans font-medium text-[#2563EB]">Mixed Pass</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                      <div>{formatDateDDMMYYYY(r.outward_date)}</div>
                      {r.actual_dispatch_date && (
                        <div className="text-[10px] text-slate-400">
                          Out: {formatDateDDMMYYYY(r.actual_dispatch_date)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">{r.department_name}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#0F2342]">{r.asset_name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {r.asset_code || 'Consumable'} {r.serial_number ? `· S/N ${r.serial_number}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-amber-800">{r.purpose_name}</div>
                      <div className="text-[11px] text-slate-500 max-w-[220px] truncate">
                        {r.non_returnable_reason || '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">{r.vendor_name || r.destination_name}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-[#0F2342]">
                      {r.quantity_outward} {r.unit}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      <div>{formatINR(r.estimated_value)}</div>
                      <div className="text-[10px] text-slate-400">Book: {formatINR(r.book_value)}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#0F2342]">{r.lifecycle_status}</div>
                      <div className="text-[10px] text-slate-400">{r.approval_status}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs no-print">
            <span className="text-slate-500 tabular-nums">
              Page {page} of {totalPages} · {sortedRegister.length} item(s)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
