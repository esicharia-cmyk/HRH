import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Edit3,
  Eye,
  FileUp,
  Plus,
  QrCode,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, getAuthToken } from '../lib/api';
import { exportToExcel, parseExcelFile } from '../lib/exportUtils';
import { formatDateDDMMYYYY, formatINR } from '../lib/format';
import { QrCodeCanvas } from '../components/QrCodeCanvas';
import type { AssetRecord } from '../types/ham';

interface LicenseRecord {
  id: string;
  asset_id: string;
  asset_code: string;
  software_name: string;
  license_key_masked: string;
  license_type: string;
  seats_total: number;
  seats_used: number;
  renewal_date: string | null;
  vendor_name: string | null;
  department_name: string | null;
  status: string;
}

interface CustodyRecord {
  id: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  department_name: string;
  employee_name: string;
  emp_code: string;
  location_name: string | null;
  assignment_date: string;
  handover_date: string | null;
  acknowledged: number;
  is_current: number;
}

export function AssetRegistryView() {
  const { masters, hasPermission, notify } = useAuth();
  const [subTab, setSubTab] = useState<'register' | 'licenses' | 'custody' | 'qr'>('register');
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [licenses, setLicenses] = useState<LicenseRecord[]>([]);
  const [custodyList, setCustodyList] = useState<CustodyRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 12;

  // Modals
  const [showForm, setShowForm] = useState(false);
  const [editingAsset, setEditingAsset] = useState<AssetRecord | null>(null);
  const [detailAsset, setDetailAsset] = useState<{
    asset: AssetRecord;
    documents: Array<{ id: string; file_name: string; bucket: string; document_type: string; created_at: string }>;
    custody: Array<{ id: string; department_name: string; employee_name: string; assignment_date: string; acknowledged: number; is_current: number }>;
    movements: Array<{ movement_type: string; pass_number: string; movement_date: string; counterparty: string; qty: number; approval_status: string }>;
    repairs: Array<{ repair_number: string; issue_description: string; repair_status_name: string; estimated_cost: number }>;
  } | null>(null);

  // Custody modal
  const [showCustodyForm, setShowCustodyForm] = useState(false);
  const [custodyForm, setCustodyForm] = useState({ asset_id: '', department_id: '', employee_id: '', location_id: '', remarks: '' });

  // QR Scanner Lookup
  const [qrInput, setQrInput] = useState('');
  const [qrResult, setQrResult] = useState<{
    asset: AssetRecord;
    movements: Array<{ movement_type: string; pass_number: string; movement_date: string; counterparty: string; qty: number }>;
  } | null>(null);

  const emptyForm = {
    asset_code: '',
    asset_name: '',
    category_id: '',
    subcategory_id: '',
    asset_type_id: '',
    description: '',
    manufacturer: '',
    model_number: '',
    serial_number: '',
    barcode: '',
    quantity: 1,
    unit: 'Nos',
    purchase_date: '',
    purchase_cost: 0,
    invoice_number: '',
    warranty_start_date: '',
    warranty_end_date: '',
    amc_start_date: '',
    amc_end_date: '',
    vendor_id: '',
    current_department_id: '',
    current_location_id: '',
    assigned_employee_id: '',
    condition_id: '',
    status_id: '',
    license_key_masked: '',
    license_type: 'Enterprise Subscription',
    seats_total: 1,
    renewal_date: '',
  };
  const [form, setForm] = useState(emptyForm);

  async function loadAll() {
    setLoading(true);
    try {
      const [aRes, lRes, cRes] = await Promise.all([
        apiRequest<{ assets: AssetRecord[] }>('/api/assets'),
        apiRequest<{ licenses: LicenseRecord[] }>('/api/assets/software-licenses'),
        apiRequest<{ custody: CustodyRecord[] }>('/api/assets/custody/all'),
      ]);
      setAssets(aRes.assets);
      setLicenses(lRes.licenses);
      setCustodyList(cRes.custody);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load assets');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (deptFilter && a.current_department_id !== deptFilter) return false;
      if (catFilter && a.category_id !== catFilter) return false;
      if (typeFilter && a.asset_type_id !== typeFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${a.asset_code} ${a.asset_uid} ${a.asset_name} ${a.serial_number || ''} ${a.manufacturer || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assets, deptFilter, catFilter, typeFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredAssets.length / pageSize));
  const pagedAssets = filteredAssets.slice((page - 1) * pageSize, page * pageSize);

  const selectedAssetType = (masters.asset_types || []).find((t) => t.id === form.asset_type_id);
  const isIntangible = selectedAssetType?.code === 'INTANGIBLE';

  const filteredSubcategories = (masters.asset_subcategories || []).filter(
    (s) => !form.category_id || s.parent_category_id === form.category_id
  );

  function openCreate() {
    setEditingAsset(null);
    setForm({
      ...emptyForm,
      asset_code: `HLGRH-AST-${String(assets.length + 1).padStart(4, '0')}`,
      asset_type_id: masters.asset_types?.[0]?.id || '',
      category_id: masters.asset_categories?.[0]?.id || '',
      current_department_id: masters.departments?.[0]?.id || '',
      condition_id: masters.asset_conditions?.find((c) => c.code === 'GOOD')?.id || masters.asset_conditions?.[0]?.id || '',
      status_id: masters.asset_statuses?.find((s) => s.code === 'ACT')?.id || masters.asset_statuses?.[0]?.id || '',
    });
    setShowForm(true);
  }

  function openEdit(a: AssetRecord) {
    setEditingAsset(a);
    setForm({
      ...emptyForm,
      asset_code: a.asset_code,
      asset_name: a.asset_name,
      category_id: a.category_id,
      subcategory_id: a.subcategory_id || '',
      asset_type_id: a.asset_type_id,
      description: a.description || '',
      manufacturer: a.manufacturer || '',
      model_number: a.model_number || '',
      serial_number: a.serial_number || '',
      barcode: a.barcode || '',
      quantity: a.quantity,
      unit: a.unit || 'Nos',
      purchase_date: a.purchase_date || '',
      purchase_cost: a.purchase_cost,
      invoice_number: a.invoice_number || '',
      warranty_start_date: a.warranty_start_date || '',
      warranty_end_date: a.warranty_end_date || '',
      amc_start_date: a.amc_start_date || '',
      amc_end_date: a.amc_end_date || '',
      vendor_id: a.vendor_id || '',
      current_department_id: a.current_department_id,
      current_location_id: a.current_location_id || '',
      assigned_employee_id: a.assigned_employee_id || '',
      condition_id: a.condition_id,
      status_id: a.status_id,
    });
    setShowForm(true);
  }

  async function handleSaveAsset(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editingAsset) {
        await apiRequest(`/api/assets/${editingAsset.id}`, {
          method: 'PUT',
          body: JSON.stringify(form),
        });
        notify('success', `Asset ${form.asset_code} updated.`);
      } else {
        await apiRequest('/api/assets', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        notify('success', `Asset ${form.asset_code} registered.`);
      }
      setShowForm(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save asset');
    }
  }

  async function openDetail(id: string) {
    try {
      const res = await apiRequest<typeof detailAsset>(`/api/assets/${id}`);
      setDetailAsset(res);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load asset details');
    }
  }

  async function handleUploadDoc(e: React.ChangeEvent<HTMLInputElement>, bucket: string) {
    const file = e.target.files?.[0];
    if (!file || !detailAsset) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiRequest('/api/assets/documents/upload', {
          method: 'POST',
          body: JSON.stringify({
            bucket,
            file_name: file.name,
            mime_type: file.type || 'application/octet-stream',
            base64_data: String(reader.result),
            asset_id: detailAsset.asset.id,
            document_type: bucket === 'purchase-invoices' ? 'Tax Invoice' : 'Asset Photo',
          }),
        });
        notify('success', `Uploaded ${file.name}`);
        await openDetail(detailAsset.asset.id);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Upload failed');
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleDownloadDoc(docId: string, fileName: string) {
    const token = getAuthToken();
    const res = await fetch(`/api/assets/documents/${docId}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      notify('error', 'Failed to download document');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleExcelImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await parseExcelFile(file);
      const res = await apiRequest<{ inserted: number; errors: string[] }>('/api/assets/import', {
        method: 'POST',
        body: JSON.stringify({ rows }),
      });
      notify('success', `Imported ${res.inserted} asset(s). ${res.errors.length ? `Skipped ${res.errors.length}.` : ''}`);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Excel import failed');
    }
  }

  async function handleQrLookup(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<typeof qrResult>(`/api/assets/lookup/qr?code=${encodeURIComponent(qrInput)}`);
      setQrResult(res);
    } catch (err) {
      setQrResult(null);
      notify('error', err instanceof Error ? err.message : 'Asset not found');
    }
  }

  async function handleAssignCustody(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/assets/custody', {
        method: 'POST',
        body: JSON.stringify(custodyForm),
      });
      notify('success', 'Asset custody assigned.');
      setShowCustodyForm(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Custody assignment failed');
    }
  }

  async function handleAckCustody(id: string) {
    try {
      await apiRequest(`/api/assets/custody/${id}/acknowledge`, { method: 'PATCH' });
      notify('success', 'Custody acknowledged.');
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Acknowledgement failed');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Hospital Asset Management</h2>
          <p className="text-xs text-slate-500">
            Fixed, Tangible &amp; Intangible Asset Registry · QR Tracking · Software Licenses · Employee Custody
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasPermission('assets', 'create') && (
            <>
              <label className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer inline-flex items-center gap-1.5">
                <FileUp className="w-3.5 h-3.5" /> Import Excel
                <input type="file" accept=".xlsx" className="hidden" onChange={handleExcelImport} />
              </label>
              <button
                onClick={openCreate}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Register Asset
              </button>
            </>
          )}
          <button
            onClick={() =>
              exportToExcel(
                'HLGRH_Asset_Registry.xlsx',
                'Asset Register',
                [
                  { header: 'Asset UID', key: 'asset_uid', width: 16 },
                  { header: 'Asset Code', key: 'asset_code', width: 18 },
                  { header: 'Asset Name', key: 'asset_name', width: 32 },
                  { header: 'Type', key: 'asset_type_name', width: 16 },
                  { header: 'Category', key: 'category_name', width: 22 },
                  { header: 'Serial Number', key: 'serial_number', width: 22 },
                  { header: 'Department', key: 'department_name', width: 18 },
                  { header: 'Qty', key: 'quantity', width: 10 },
                  { header: 'Cost (INR)', key: 'purchase_cost', width: 15 },
                  { header: 'Status', key: 'status_name', width: 16 },
                ],
                filteredAssets as unknown as Array<Record<string, unknown>>
              )
            }
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> Export Excel
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        {[
          ['register', `Asset Register (${assets.length})`],
          ['licenses', `Software Licenses (${licenses.length})`],
          ['custody', `Custody Ledger (${custodyList.length})`],
          ['qr', 'QR / Barcode Verification'],
        ].map(([key, label]) => (
          <button
            key={key}
            onClick={() => setSubTab(key as typeof subTab)}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              subTab === key ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600 hover:text-[#0F2342]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'register' && (
        <div className="bg-white border border-slate-200 rounded-lg">
          {/* Filter Bar */}
          <div className="p-4 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by Asset Code, Name, Serial No, OEM..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-[#0D9488]"
              />
            </div>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">All Asset Types</option>
              {(masters.asset_types || []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">All Categories</option>
              {(masters.asset_categories || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">All Departments</option>
              {(masters.departments || []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 px-4">Asset Code / UID</th>
                  <th className="py-2.5 px-4">Asset Name &amp; Model</th>
                  <th className="py-2.5 px-4">Category · Type</th>
                  <th className="py-2.5 px-4">Serial No</th>
                  <th className="py-2.5 px-4">Department</th>
                  <th className="py-2.5 px-4 text-right">Qty</th>
                  <th className="py-2.5 px-4 text-right">Cost</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-400">
                      Loading assets...
                    </td>
                  </tr>
                ) : pagedAssets.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-400">
                      No assets match the selected filters.
                    </td>
                  </tr>
                ) : (
                  pagedAssets.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono tabular-nums">
                        <div className="font-semibold text-[#0F2342]">{a.asset_code}</div>
                        <div className="text-[11px] text-slate-400">{a.asset_uid}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#0F2342]">{a.asset_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {a.manufacturer || '—'} · {a.model_number || '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        <div>{a.category_name}</div>
                        <div className="text-[11px] text-slate-400">{a.asset_type_name}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{a.serial_number || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-700">
                        <div>{a.department_name}</div>
                        <div className="text-[11px] text-slate-400">{a.location_name || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {a.quantity} {a.unit}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#0F2342]">
                        {formatINR(a.purchase_cost)}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-semibold ${
                            a.status_name === 'Active'
                              ? 'text-[#16A34A]'
                              : a.status_name === 'Outside Hospital'
                                ? 'text-[#D97706]'
                                : a.status_name === 'Under Repair'
                                  ? 'text-[#DC2626]'
                                  : 'text-slate-600'
                          }`}
                        >
                          {a.status_name}
                        </span>
                        <div className="text-[11px] text-slate-400">{a.condition_name}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          onClick={() => openDetail(a.id)}
                          className="p-1.5 text-slate-500 hover:text-[#0D9488]"
                          title="View Details & QR"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {hasPermission('assets', 'edit') && (
                          <button
                            onClick={() => openEdit(a)}
                            className="p-1.5 text-slate-500 hover:text-[#0F2342]"
                            title="Edit Asset"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing {pagedAssets.length} of {filteredAssets.length} asset(s)
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-2.5 py-1 border border-slate-200 rounded disabled:opacity-40"
              >
                Prev
              </button>
              <span className="tabular-nums">
                Page {page} of {totalPages}
              </span>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-200 rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'licenses' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="p-4 border-b border-slate-200">
            <h3 className="text-sm font-bold text-[#0F2342]">Intangible Assets &amp; Software License Lifecycle</h3>
            <p className="text-xs text-slate-500">Seat allocations, renewal schedules, and HIS/PACS subscriptions</p>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Asset Code</th>
                <th className="py-2.5 px-4">Software / License Name</th>
                <th className="py-2.5 px-4">License Type</th>
                <th className="py-2.5 px-4">Key (Masked)</th>
                <th className="py-2.5 px-4 text-right">Seats Used / Total</th>
                <th className="py-2.5 px-4">Renewal Date</th>
                <th className="py-2.5 px-4">Vendor</th>
                <th className="py-2.5 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {licenses.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono">{l.asset_code}</td>
                  <td className="py-2.5 px-4 font-semibold text-[#0F2342]">{l.software_name}</td>
                  <td className="py-2.5 px-4 text-slate-600">{l.license_type}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">{l.license_key_masked}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    {l.seats_used} / {l.seats_total}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateDDMMYYYY(l.renewal_date)}</td>
                  <td className="py-2.5 px-4 text-slate-600">{l.vendor_name || '—'}</td>
                  <td className="py-2.5 px-4 font-semibold text-[#16A34A]">{l.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'custody' && (
        <div className="bg-white border border-slate-200 rounded-lg">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[#0F2342]">Employee-Wise Asset Custody Ledger</h3>
              <p className="text-xs text-slate-500">Assignment, handover dates, and custodian acknowledgement</p>
            </div>
            {hasPermission('assets', 'edit') && (
              <button
                onClick={() => {
                  setCustodyForm({
                    asset_id: assets[0]?.id || '',
                    department_id: masters.departments?.[0]?.id || '',
                    employee_id: masters.employees?.[0]?.id || '',
                    location_id: masters.locations?.[0]?.id || '',
                    remarks: '',
                  });
                  setShowCustodyForm(true);
                }}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg"
              >
                Assign Custody
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 px-4">Asset</th>
                  <th className="py-2.5 px-4">Custodian Employee</th>
                  <th className="py-2.5 px-4">Department · Location</th>
                  <th className="py-2.5 px-4">Assigned On</th>
                  <th className="py-2.5 px-4">Handover Date</th>
                  <th className="py-2.5 px-4">Acknowledgement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {custodyList.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#0F2342]">{c.asset_name}</div>
                      <div className="text-[11px] font-mono text-slate-400">{c.asset_code}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-800">{c.employee_name}</div>
                      <div className="text-[11px] font-mono text-slate-400">{c.emp_code}</div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {c.department_name} · {c.location_name || '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateDDMMYYYY(c.assignment_date)}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateDDMMYYYY(c.handover_date)}</td>
                    <td className="py-2.5 px-4">
                      {c.acknowledged ? (
                        <span className="font-semibold text-[#16A34A]">
                          Acknowledged {c.is_current ? '(Current)' : '(Past)'}
                        </span>
                      ) : (
                        <button
                          onClick={() => handleAckCustody(c.id)}
                          className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0F2342] rounded"
                        >
                          Acknowledge Receipt
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'qr' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="max-w-xl">
            <h3 className="text-sm font-bold text-[#0F2342]">QR Code &amp; Barcode Asset Verification</h3>
            <p className="text-xs text-slate-500 mt-1">
              Scan with a USB/Bluetooth barcode scanner or paste Asset Code, Serial Number, or QR JSON payload.
            </p>
            <form onSubmit={handleQrLookup} className="mt-4 flex gap-2">
              <input
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder="e.g. HLGRH-AST-0001 or DRG-V600-88412"
                className="flex-1 px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
              >
                <QrCode className="w-4 h-4" /> Verify Asset
              </button>
            </form>
          </div>

          {qrResult && (
            <div className="border-t border-slate-200 pt-5 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="flex flex-col items-center justify-center p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <QrCodeCanvas value={qrResult.asset.qr_code_payload} size={156} />
                <p className="text-xs font-mono font-semibold text-[#0F2342] mt-3">{qrResult.asset.asset_code}</p>
                <p className="text-[11px] text-slate-500">{qrResult.asset.asset_uid}</p>
              </div>
              <div className="md:col-span-2 space-y-3 text-xs">
                <h4 className="text-base font-bold text-[#0F2342]">{qrResult.asset.asset_name}</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="text-slate-400">Serial Number:</span>{' '}
                    <span className="font-mono font-semibold">{qrResult.asset.serial_number || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Category:</span>{' '}
                    <span className="font-semibold">{qrResult.asset.category_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Department:</span>{' '}
                    <span className="font-semibold">{qrResult.asset.department_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Location:</span>{' '}
                    <span className="font-semibold">{qrResult.asset.location_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Custodian:</span>{' '}
                    <span className="font-semibold">{qrResult.asset.assigned_employee_name || 'Unassigned'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Current Status:</span>{' '}
                    <span className="font-semibold text-[#0D9488]">{qrResult.asset.status_name}</span>
                  </div>
                </div>
                <div className="pt-2">
                  <p className="font-semibold text-[#0F2342] mb-1.5">Recent Movement History</p>
                  {qrResult.movements.length === 0 ? (
                    <p className="text-slate-400">No gate pass movements recorded.</p>
                  ) : (
                    <div className="space-y-1">
                      {qrResult.movements.map((m, i) => (
                        <div key={i} className="flex items-center justify-between py-1 border-b border-slate-100">
                          <span>
                            {m.movement_type} · <strong className="font-mono">{m.pass_number}</strong> · {m.counterparty}
                          </span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {formatDateDDMMYYYY(m.movement_date)} · Qty {m.qty}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Asset Create / Edit Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#0F2342]">
                {editingAsset ? `Edit Asset · ${editingAsset.asset_code}` : 'Register New Hospital Asset'}
              </h3>
              <button onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveAsset} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Asset Code *</label>
                  <input
                    required
                    disabled={Boolean(editingAsset)}
                    value={form.asset_code}
                    onChange={(e) => setForm({ ...form, asset_code: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Asset Name *</label>
                  <input
                    required
                    value={form.asset_name}
                    onChange={(e) => setForm({ ...form, asset_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Asset Type *</label>
                  <select
                    required
                    value={form.asset_type_id}
                    onChange={(e) => setForm({ ...form, asset_type_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Type</option>
                    {(masters.asset_types || []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Asset Category *</label>
                  <select
                    required
                    value={form.category_id}
                    onChange={(e) => setForm({ ...form, category_id: e.target.value, subcategory_id: '' })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Category</option>
                    {(masters.asset_categories || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Subcategory</label>
                  <select
                    value={form.subcategory_id}
                    onChange={(e) => setForm({ ...form, subcategory_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Optional</option>
                    {filteredSubcategories.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Manufacturer</label>
                  <input
                    value={form.manufacturer}
                    onChange={(e) => setForm({ ...form, manufacturer: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Model Number</label>
                  <input
                    value={form.model_number}
                    onChange={(e) => setForm({ ...form, model_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Serial Number (Unique)</label>
                  <input
                    value={form.serial_number}
                    onChange={(e) => setForm({ ...form, serial_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Quantity *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Unit</label>
                  <select
                    value={form.unit}
                    onChange={(e) => setForm({ ...form, unit: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.measurement_units || []).map((u) => (
                      <option key={u.id} value={u.name}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Purchase Cost (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.purchase_cost}
                    onChange={(e) => setForm({ ...form, purchase_cost: Number(e.target.value) })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Purchase Date</label>
                  <input
                    type="date"
                    value={form.purchase_date}
                    onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Invoice Number</label>
                  <input
                    value={form.invoice_number}
                    onChange={(e) => setForm({ ...form, invoice_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Vendor</label>
                  <select
                    value={form.vendor_id}
                    onChange={(e) => setForm({ ...form, vendor_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Vendor</option>
                    {(masters.vendors || []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                  <select
                    required
                    value={form.current_department_id}
                    onChange={(e) => setForm({ ...form, current_department_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Department</option>
                    {(masters.departments || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Location</label>
                  <select
                    value={form.current_location_id}
                    onChange={(e) => setForm({ ...form, current_location_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Location</option>
                    {(masters.locations || []).map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned Custodian</label>
                  <select
                    value={form.assigned_employee_id}
                    onChange={(e) => setForm({ ...form, assigned_employee_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(masters.employees || []).map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.name} ({emp.employee_id})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Condition *</label>
                  <select
                    required
                    value={form.condition_id}
                    onChange={(e) => setForm({ ...form, condition_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.asset_conditions || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status *</label>
                  <select
                    required
                    value={form.status_id}
                    onChange={(e) => setForm({ ...form, status_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.asset_statuses || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Warranty End Date</label>
                  <input
                    type="date"
                    value={form.warranty_end_date}
                    onChange={(e) => setForm({ ...form, warranty_end_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">AMC End Date</label>
                  <input
                    type="date"
                    value={form.amc_end_date}
                    onChange={(e) => setForm({ ...form, amc_end_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {isIntangible && !editingAsset && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Masked License Key</label>
                    <input
                      value={form.license_key_masked}
                      onChange={(e) => setForm({ ...form, license_key_masked: e.target.value })}
                      placeholder="HLGRH-XXXX-XXXX-1234"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Total Seats</label>
                    <input
                      type="number"
                      min={1}
                      value={form.seats_total}
                      onChange={(e) => setForm({ ...form, seats_total: Number(e.target.value) })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Renewal Date</label>
                    <input
                      type="date"
                      value={form.renewal_date}
                      onChange={(e) => setForm({ ...form, renewal_date: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-slate-700"
                >
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  {editingAsset ? 'Save Changes' : 'Register Asset'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Asset Detail Drawer / Modal with QR & Document Storage */}
      {detailAsset && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-mono text-[#0D9488]">
                  {detailAsset.asset.asset_code} · {detailAsset.asset.asset_uid}
                </p>
                <h3 className="text-lg font-bold text-[#0F2342]">{detailAsset.asset.asset_name}</h3>
              </div>
              <button onClick={() => setDetailAsset(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
              <div className="flex flex-col items-center p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <QrCodeCanvas value={detailAsset.asset.qr_code_payload} size={136} />
                <span className="text-[11px] font-mono text-slate-500 mt-2">{detailAsset.asset.barcode}</span>
              </div>
              <div className="md:col-span-3 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="text-slate-400 block">Department</span>
                  <strong>{detailAsset.asset.department_name}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Location</span>
                  <strong>{detailAsset.asset.location_name || '—'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Custodian</span>
                  <strong>{detailAsset.asset.assigned_employee_name || 'Unassigned'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Serial Number</span>
                  <strong className="font-mono">{detailAsset.asset.serial_number || '—'}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Purchase Cost</span>
                  <strong className="font-mono">{formatINR(detailAsset.asset.purchase_cost)}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Warranty / AMC End</span>
                  <strong className="font-mono">
                    {formatDateDDMMYYYY(detailAsset.asset.amc_end_date || detailAsset.asset.warranty_end_date)}
                  </strong>
                </div>
              </div>
            </div>

            {/* Documents Upload */}
            <div className="border-t border-slate-200 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h4 className="text-xs font-bold text-[#0F2342]">Attached Invoices &amp; Photographs</h4>
                <div className="flex items-center gap-2">
                  <label className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50 inline-flex items-center gap-1">
                    <Upload className="w-3.5 h-3.5" /> Upload Invoice
                    <input type="file" className="hidden" onChange={(e) => handleUploadDoc(e, 'purchase-invoices')} />
                  </label>
                  <label className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50 inline-flex items-center gap-1">
                    <Upload className="w-3.5 h-3.5" /> Upload Photo
                    <input type="file" accept="image/*" className="hidden" onChange={(e) => handleUploadDoc(e, 'asset-images')} />
                  </label>
                </div>
              </div>
              {detailAsset.documents.length === 0 ? (
                <p className="text-xs text-slate-400">No documents attached yet.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {detailAsset.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between px-3 py-2 bg-slate-50 border border-slate-200 rounded text-xs"
                    >
                      <span className="truncate">
                        {doc.file_name} · <span className="text-slate-400">{doc.document_type}</span>
                      </span>
                      <button
                        onClick={() => handleDownloadDoc(doc.id, doc.file_name)}
                        className="text-[#0D9488] font-semibold ml-2 shrink-0"
                      >
                        Download
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Movement History */}
            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-bold text-[#0F2342] mb-2">Gate Pass Movement History</h4>
              {detailAsset.movements.length === 0 ? (
                <p className="text-xs text-slate-400">No gate pass movements recorded.</p>
              ) : (
                <div className="space-y-1 text-xs">
                  {detailAsset.movements.map((m, idx) => (
                    <div key={idx} className="flex justify-between py-1.5 border-b border-slate-100">
                      <span>
                        <strong>{m.movement_type}</strong> · <span className="font-mono">{m.pass_number}</span> ·{' '}
                        {m.counterparty}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {formatDateDDMMYYYY(m.movement_date)} · Qty {m.qty} · {m.approval_status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Assign Custody Modal */}
      {showCustodyForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h3 className="text-base font-bold text-[#0F2342] mb-4">Assign Asset Custody</h3>
            <form onSubmit={handleAssignCustody} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Asset *</label>
                <select
                  required
                  value={custodyForm.asset_id}
                  onChange={(e) => setCustodyForm({ ...custodyForm, asset_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.asset_code} — {a.asset_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                <select
                  required
                  value={custodyForm.department_id}
                  onChange={(e) => setCustodyForm({ ...custodyForm, department_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(masters.departments || []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Employee Custodian *</label>
                <select
                  required
                  value={custodyForm.employee_id}
                  onChange={(e) => setCustodyForm({ ...custodyForm, employee_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(masters.employees || []).map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name} ({emp.employee_id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Location</label>
                <select
                  value={custodyForm.location_id}
                  onChange={(e) => setCustodyForm({ ...custodyForm, location_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Optional</option>
                  {(masters.locations || []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCustodyForm(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Save Assignment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
