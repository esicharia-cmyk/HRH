import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Printer, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { exportTableToPDF, exportToCSV, exportToExcel } from '../lib/exportUtils';

const REPORT_CATALOG: Array<{ key: string; title: string; group: string }> = [
  { key: 'complete-asset-register', title: '01. Complete Asset Register', group: 'Asset Reports' },
  { key: 'department-asset-register', title: '02. Department-wise Asset Register', group: 'Asset Reports' },
  { key: 'category-asset-register', title: '03. Category-wise Asset Register', group: 'Asset Reports' },
  { key: 'inward-register', title: '04. Inward Gate Pass Register', group: 'Gate Pass Reports' },
  { key: 'outward-register', title: '05. Outward Gate Pass Register', group: 'Gate Pass Reports' },
  { key: 'pending-return', title: '06. Pending Asset Return Report', group: 'Return Reconciliation' },
  { key: 'partial-return', title: '07. Partial Asset Return Report', group: 'Return Reconciliation' },
  { key: 'overdue-assets', title: '08. Overdue Asset Report', group: 'Return Reconciliation' },
  { key: 'vendor-outstanding', title: '09. Vendor-wise Outstanding Asset Report', group: 'Return Reconciliation' },
  { key: 'repair-history', title: '10. Repair History Report', group: 'Repair & AMC' },
  { key: 'repair-cost-analysis', title: '11. Repair Cost Analysis', group: 'Repair & AMC' },
  { key: 'amc-warranty-expiry', title: '12. AMC and Warranty Expiry Report', group: 'Repair & AMC' },
  { key: 'department-custody', title: '13. Department-wise Asset Custody Report', group: 'Custody & Transfers' },
  { key: 'asset-transfer', title: '14. Asset Transfer Report', group: 'Custody & Transfers' },
  { key: 'asset-movement-history', title: '15. Asset Movement History', group: 'Custody & Transfers' },
  { key: 'security-gate-movement', title: '16. Security Gate Movement Report', group: 'Gate Pass Reports' },
  { key: 'approval-pending', title: '17. Approval Pending Report', group: 'Governance' },
  { key: 'rejected-transactions', title: '18. Rejected Transaction Report', group: 'Governance' },
  { key: 'damaged-assets', title: '19. Damaged Asset Report', group: 'Asset Reports' },
  { key: 'lost-scrapped-assets', title: '20. Lost and Scrapped Asset Report', group: 'Asset Reports' },
  { key: 'monthly-summary', title: '21. Monthly Inward/Outward Summary', group: 'Gate Pass Reports' },
  { key: 'user-activity-audit', title: '22. User Activity Audit Report', group: 'Governance' },
  { key: 'asset-verification', title: '23. Asset Verification Report', group: 'Asset Reports' },
  { key: 'vendor-performance', title: '24. Vendor Performance Report', group: 'Governance' },
  { key: 'asset-utilization', title: '25. Asset Utilization Report', group: 'Asset Reports' },
  { key: 'master-modification-history', title: '26. Master Modification History Report', group: 'Governance' },
];

export function ReportsView() {
  const { masters, notify } = useAuth();
  const [selectedKey, setSelectedKey] = useState(REPORT_CATALOG[0].key);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');

  async function runReport() {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        fromDate,
        toDate,
        departmentId,
        vendorId,
        categoryId,
      });
      const res = await apiRequest<{ rows: Array<Record<string, unknown>> }>(
        `/api/ops/reports/${selectedKey}?${qs.toString()}`
      );
      setRows(res.rows);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to run report');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    runReport();
  }, [selectedKey, fromDate, toDate, departmentId, vendorId, categoryId]);

  const filteredRows = useMemo(() => {
    if (!search.trim()) return rows;
    const q = search.toLowerCase();
    return rows.filter((r) => Object.values(r).join(' ').toLowerCase().includes(q));
  }, [rows, search]);

  const columns = useMemo(() => {
    const first = filteredRows[0] || rows[0];
    if (!first) return [];
    return Object.keys(first).map((k) => ({
      key: k,
      header: k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      width: 22,
    }));
  }, [filteredRows, rows]);

  const currentMeta = REPORT_CATALOG.find((r) => r.key === selectedKey) || REPORT_CATALOG[0];

  async function logExport(format: string) {
    await apiRequest('/api/ops/reports/export-audit', {
      method: 'POST',
      body: JSON.stringify({ reportKey: selectedKey, format }),
    }).catch(() => null);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Enterprise Reports Center (26 Reports)</h2>
          <p className="text-xs text-slate-500">
            Live Supabase/SQL queries with Excel (.xlsx), PDF, CSV export, and audit-logged downloads.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            disabled={filteredRows.length === 0}
            onClick={async () => {
              await exportToExcel(`${selectedKey}.xlsx`, currentMeta.title, columns, filteredRows);
              await logExport('EXCEL');
              notify('success', 'Excel report exported.');
            }}
            className="px-3 py-2 text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#16A34A]" /> Excel
          </button>
          <button
            disabled={filteredRows.length === 0}
            onClick={async () => {
              exportTableToPDF(`${selectedKey}.pdf`, currentMeta.title, `${filteredRows.length} records`, columns, filteredRows);
              await logExport('PDF');
              notify('success', 'PDF report exported.');
            }}
            className="px-3 py-2 text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <FileText className="w-3.5 h-3.5 text-[#DC2626]" /> PDF
          </button>
          <button
            disabled={filteredRows.length === 0}
            onClick={async () => {
              exportToCSV(`${selectedKey}.csv`, columns, filteredRows);
              await logExport('CSV');
              notify('success', 'CSV report exported.');
            }}
            className="px-3 py-2 text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
          <button
            onClick={() => window.print()}
            className="px-3 py-2 text-xs font-semibold bg-[#0F2342] text-white rounded-lg inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Print
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-3 bg-white border border-slate-200 rounded-lg p-2 max-h-[680px] overflow-y-auto no-print">
          <p className="px-3 py-2 text-[11px] font-bold text-slate-400">ALL HOSPITAL REPORTS</p>
          <div className="space-y-0.5">
            {REPORT_CATALOG.map((r) => (
              <button
                key={r.key}
                onClick={() => setSelectedKey(r.key)}
                className={`w-full text-left px-3 py-2 text-xs rounded-md transition-colors ${
                  selectedKey === r.key ? 'bg-[#0F2342] text-white font-semibold' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {r.title}
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-9 bg-white border border-slate-200 rounded-lg">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#0F2342]">{currentMeta.title}</h3>
              <span className="text-xs text-slate-500 tabular-nums">{filteredRows.length} row(s)</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 no-print">
              <div className="relative lg:col-span-2">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search report rows..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                title="From Date"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                title="To Date"
              />
              <select
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="">All Depts</option>
                {(masters.departments || []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <select
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="">All Vendors</option>
                {(masters.vendors || []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[560px]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  {columns.map((c) => (
                    <th key={c.key} className="py-2.5 px-3 whitespace-nowrap">
                      {c.header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={Math.max(1, columns.length)} className="py-8 text-center text-slate-400">
                      Running report query...
                    </td>
                  </tr>
                ) : filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, columns.length)} className="py-8 text-center text-slate-400">
                      No matching records found for this report.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row, i) => (
                    <tr key={i} className="hover:bg-slate-50">
                      {columns.map((c) => (
                        <td key={c.key} className="py-2 px-3 whitespace-nowrap text-slate-700 tabular-nums">
                          {String(row[c.key] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
