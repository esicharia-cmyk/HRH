import React, { useEffect, useMemo, useState } from 'react';
import { Download, Edit3, FileUp, History, Plus, Power, Search, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { exportToExcel, parseExcelFile } from '../lib/exportUtils';
import { formatDateTimeIST } from '../lib/format';
import type { MasterItem } from '../types/ham';

interface MasterFieldDef {
  key: string;
  label: string;
  required?: boolean;
  type?: 'text' | 'boolean' | 'date' | 'number' | 'select';
  masterRef?: string;
}

const MASTER_DEFS: Array<{ key: string; label: string; fields: MasterFieldDef[] }> = [
  {
    key: 'departments',
    label: 'Department Master',
    fields: [
      { key: 'code', label: 'Department Code', required: true },
      { key: 'name', label: 'Department Name', required: true },
      { key: 'head_name', label: 'Department Head' },
      { key: 'location', label: 'Location' },
      { key: 'contact_number', label: 'Contact Number' },
      { key: 'email', label: 'Email' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'designations',
    label: 'Designation Master',
    fields: [
      { key: 'code', label: 'Designation Code', required: true },
      { key: 'name', label: 'Designation Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'employees',
    label: 'Employee Master',
    fields: [
      { key: 'employee_id', label: 'Employee ID', required: true },
      { key: 'name', label: 'Employee Name', required: true },
      { key: 'department_id', label: 'Department', type: 'select', masterRef: 'departments' },
      { key: 'designation_id', label: 'Designation', type: 'select', masterRef: 'designations' },
      { key: 'mobile_number', label: 'Mobile Number' },
      { key: 'email', label: 'Email' },
      { key: 'joining_date', label: 'Joining Date', type: 'date' },
      { key: 'status', label: 'Employee Status' },
    ],
  },
  {
    key: 'vendors',
    label: 'Vendor Master',
    fields: [
      { key: 'code', label: 'Vendor Code', required: true },
      { key: 'name', label: 'Vendor Name', required: true },
      { key: 'vendor_type', label: 'Vendor Type', required: true },
      { key: 'vendor_category_id', label: 'Vendor Category', type: 'select', masterRef: 'vendor_categories' },
      { key: 'contact_person', label: 'Contact Person' },
      { key: 'mobile_number', label: 'Mobile Number' },
      { key: 'email', label: 'Email' },
      { key: 'gst_number', label: 'GST Number' },
      { key: 'pan_number', label: 'PAN Number' },
      { key: 'city', label: 'City' },
      { key: 'state', label: 'State' },
      { key: 'pincode', label: 'Pincode' },
      { key: 'address', label: 'Address' },
    ],
  },
  {
    key: 'locations',
    label: 'Location Master',
    fields: [
      { key: 'code', label: 'Location Code', required: true },
      { key: 'name', label: 'Location Name', required: true },
      { key: 'building_id', label: 'Building', type: 'select', masterRef: 'buildings' },
      { key: 'floor_id', label: 'Floor', type: 'select', masterRef: 'floors' },
      { key: 'department_id', label: 'Department', type: 'select', masterRef: 'departments' },
      { key: 'room_number', label: 'Room Number' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'asset_categories',
    label: 'Asset Category Master',
    fields: [
      { key: 'code', label: 'Category Code', required: true },
      { key: 'name', label: 'Category Name', required: true },
      { key: 'asset_type_id', label: 'Asset Type', type: 'select', masterRef: 'asset_types' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'asset_subcategories',
    label: 'Asset Subcategory Master',
    fields: [
      { key: 'code', label: 'Subcategory Code', required: true },
      { key: 'name', label: 'Subcategory Name', required: true },
      { key: 'parent_category_id', label: 'Parent Category', required: true, type: 'select', masterRef: 'asset_categories' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'asset_types',
    label: 'Asset Type Master',
    fields: [
      { key: 'code', label: 'Type Code', required: true },
      { key: 'name', label: 'Type Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'asset_conditions',
    label: 'Asset Condition Master',
    fields: [
      { key: 'code', label: 'Condition Code', required: true },
      { key: 'name', label: 'Condition Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'asset_statuses',
    label: 'Asset Status Master',
    fields: [
      { key: 'code', label: 'Status Code', required: true },
      { key: 'name', label: 'Status Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'inward_types',
    label: 'Inward Type Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Inward Type Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'outward_purposes',
    label: 'Outward Purpose Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Purpose Name', required: true },
      { key: 'requires_return', label: 'Requires Return', type: 'boolean' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'buildings',
    label: 'Building Master',
    fields: [
      { key: 'code', label: 'Building Code', required: true },
      { key: 'name', label: 'Building Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'floors',
    label: 'Floor Master',
    fields: [
      { key: 'code', label: 'Floor Code', required: true },
      { key: 'name', label: 'Floor Name', required: true },
      { key: 'building_id', label: 'Building', type: 'select', masterRef: 'buildings' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'rooms',
    label: 'Room Master',
    fields: [
      { key: 'code', label: 'Room Code', required: true },
      { key: 'name', label: 'Room Name', required: true },
      { key: 'floor_id', label: 'Floor', type: 'select', masterRef: 'floors' },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'vendor_categories',
    label: 'Vendor Category Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Category Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'repair_statuses',
    label: 'Repair Status Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Repair Status', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'transfer_reasons',
    label: 'Transfer Reason Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Transfer Reason', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'rejection_reasons',
    label: 'Rejection Reason Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Rejection Reason', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'cancellation_reasons',
    label: 'Cancellation Reason Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Cancellation Reason', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'document_types',
    label: 'Document Type Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Document Type', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'transport_types',
    label: 'Transport Type Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Transport Type', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'measurement_units',
    label: 'Measurement Unit Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Unit Name', required: true },
      { key: 'description', label: 'Description' },
    ],
  },
  {
    key: 'financial_years',
    label: 'Financial Year Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Financial Year', required: true },
      { key: 'start_date', label: 'Start Date', required: true, type: 'date' },
      { key: 'end_date', label: 'End Date', required: true, type: 'date' },
    ],
  },
  {
    key: 'gate_pass_prefixes',
    label: 'Gate Pass Prefix Master',
    fields: [
      { key: 'module', label: 'Module', required: true },
      { key: 'prefix', label: 'Prefix', required: true },
      { key: 'next_sequence', label: 'Next Sequence', type: 'number' },
    ],
  },
  {
    key: 'employee_statuses',
    label: 'Employee Status Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Status Name', required: true },
    ],
  },
  {
    key: 'notification_types',
    label: 'Notification Type Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Notification Type', required: true },
    ],
  },
  {
    key: 'approval_statuses',
    label: 'Approval Status Master',
    fields: [
      { key: 'code', label: 'Code', required: true },
      { key: 'name', label: 'Approval Status', required: true },
    ],
  },
];

export function MasterManagementView({ initialMaster = 'departments' }: { initialMaster?: string }) {
  const { masters, refreshMasters, hasPermission, notify } = useAuth();
  const [selectedMaster, setSelectedMaster] = useState(initialMaster);
  const [items, setItems] = useState<MasterItem[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [showHistory, setShowHistory] = useState(false);
  const [historyLogs, setHistoryLogs] = useState<Array<Record<string, unknown>>>([]);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<MasterItem | null>(null);
  const [formState, setFormState] = useState<Record<string, unknown>>({});

  useEffect(() => {
    setSelectedMaster(initialMaster);
  }, [initialMaster]);

  const currentDef = MASTER_DEFS.find((m) => m.key === selectedMaster) || MASTER_DEFS[0];

  async function loadMasterItems() {
    const res = await apiRequest<{ items: MasterItem[] }>(`/api/masters/${currentDef.key}`);
    setItems(res.items);
  }

  async function loadMasterHistory() {
    const res = await apiRequest<{ logs: Array<Record<string, unknown>> }>('/api/masters/history/logs');
    setHistoryLogs(res.logs);
  }

  useEffect(() => {
    loadMasterItems();
  }, [currentDef.key]);

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (statusFilter === 'active' && Number(it.is_active) !== 1) return false;
      if (statusFilter === 'inactive' && Number(it.is_active) !== 0) return false;
      if (search.trim()) {
        const hay = Object.values(it).join(' ').toLowerCase();
        if (!hay.includes(search.toLowerCase())) return false;
      }
      return true;
    });
  }, [items, statusFilter, search]);

  function openAdd() {
    setEditing(null);
    const initial: Record<string, unknown> = {};
    for (const f of currentDef.fields) {
      initial[f.key] = f.type === 'boolean' ? true : '';
    }
    setFormState(initial);
    setShowModal(true);
  }

  function openEdit(item: MasterItem) {
    setEditing(item);
    const initial: Record<string, unknown> = {};
    for (const f of currentDef.fields) {
      initial[f.key] = f.type === 'boolean' ? Number(item[f.key]) === 1 : item[f.key] ?? '';
    }
    setFormState(initial);
    setShowModal(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editing) {
        await apiRequest(`/api/masters/${currentDef.key}/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(formState),
        });
        notify('success', `${currentDef.label} record updated.`);
      } else {
        await apiRequest(`/api/masters/${currentDef.key}`, {
          method: 'POST',
          body: JSON.stringify(formState),
        });
        notify('success', `New ${currentDef.label} record created.`);
      }
      setShowModal(false);
      await Promise.all([loadMasterItems(), refreshMasters()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Save failed');
    }
  }

  async function toggleActive(item: MasterItem) {
    const nextActive = Number(item.is_active) !== 1;
    try {
      await apiRequest(`/api/masters/${currentDef.key}/${item.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      notify('success', `Record ${nextActive ? 'activated' : 'deactivated'}.`);
      await Promise.all([loadMasterItems(), refreshMasters()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Status update failed');
    }
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await parseExcelFile(file);
      const res = await apiRequest<{ inserted: number; errors: string[] }>(`/api/masters/${currentDef.key}/import`, {
        method: 'POST',
        body: JSON.stringify({ rows }),
      });
      notify('success', `Imported ${res.inserted} record(s). ${res.errors.length ? `Skipped ${res.errors.length}.` : ''}`);
      await Promise.all([loadMasterItems(), refreshMasters()]);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Import failed');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Dynamic Master Management</h2>
          <p className="text-xs text-slate-500">
            All hospital dropdowns pull live from these masters. Referenced records are deactivated rather than deleted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setShowHistory(!showHistory);
              if (!showHistory) loadMasterHistory();
            }}
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            <History className="w-3.5 h-3.5" /> {showHistory ? 'Back to Masters' : 'Audit History'}
          </button>
          {hasPermission('masters', 'create') && !showHistory && (
            <>
              <label className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer inline-flex items-center gap-1.5">
                <FileUp className="w-3.5 h-3.5" /> Excel Import
                <input type="file" accept=".xlsx" className="hidden" onChange={handleImport} />
              </label>
              <button
                onClick={openAdd}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Add {currentDef.label.replace(' Master', '')}
              </button>
            </>
          )}
          {!showHistory && (
            <button
              onClick={() =>
                exportToExcel(
                  `${currentDef.key}.xlsx`,
                  currentDef.label,
                  currentDef.fields.map((f) => ({ header: f.label, key: f.key, width: 22 })),
                  filteredItems as Array<Record<string, unknown>>
                )
              }
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Excel Export
            </button>
          )}
        </div>
      </div>

      {showHistory ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="p-4 border-b border-slate-200">
            <h3 className="text-sm font-bold text-[#0F2342]">Master Modification Audit History</h3>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Timestamp (IST)</th>
                <th className="py-2.5 px-4">Master Table</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Changed By</th>
                <th className="py-2.5 px-4">Record / Changes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {historyLogs.map((log) => (
                <tr key={String(log.id)}>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                    {formatDateTimeIST(String(log.created_at))}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[#0F2342]">{String(log.master_table)}</td>
                  <td className="py-2.5 px-4 font-semibold">{String(log.action)}</td>
                  <td className="py-2.5 px-4">{String(log.changed_by_username)}</td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 max-w-md truncate">
                    {String(log.new_value || log.record_id)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Master Category Selector */}
          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-lg p-2 max-h-[680px] overflow-y-auto">
            <p className="px-3 py-2 text-[11px] font-bold text-slate-400">CONFIGURABLE MASTERS ({MASTER_DEFS.length})</p>
            <div className="space-y-0.5">
              {MASTER_DEFS.map((m) => (
                <button
                  key={m.key}
                  onClick={() => setSelectedMaster(m.key)}
                  className={`w-full text-left px-3 py-2 text-xs rounded-md transition-colors ${
                    selectedMaster === m.key
                      ? 'bg-[#0F2342] text-white font-semibold'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Master Data Grid */}
          <div className="lg:col-span-9 bg-white border border-slate-200 rounded-lg">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#0F2342]">{currentDef.label}</h3>
                <p className="text-[11px] text-slate-400">{filteredItems.length} record(s)</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter records..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active Only</option>
                  <option value="inactive">Inactive Only</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                    {currentDef.fields.slice(0, 5).map((f) => (
                      <th key={f.key} className="py-2.5 px-4">
                        {f.label}
                      </th>
                    ))}
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      {currentDef.fields.slice(0, 5).map((f) => {
                        let display = String(item[f.key] ?? '—');
                        if (f.type === 'select' && f.masterRef && item[f.key]) {
                          const refList = masters[f.masterRef] || [];
                          const found = refList.find((r) => r.id === item[f.key]);
                          if (found?.name) display = String(found.name);
                        } else if (f.type === 'boolean') {
                          display = Number(item[f.key]) === 1 ? 'Yes' : 'No';
                        }
                        return (
                          <td key={f.key} className="py-2.5 px-4 text-slate-700">
                            {display}
                          </td>
                        );
                      })}
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-semibold ${
                            Number(item.is_active) === 1 ? 'text-[#16A34A]' : 'text-slate-400'
                          }`}
                        >
                          {Number(item.is_active) === 1 ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {hasPermission('masters', 'edit') && (
                          <>
                            <button
                              onClick={() => openEdit(item)}
                              className="p-1.5 text-slate-500 hover:text-[#0F2342]"
                              title="Edit"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => toggleActive(item)}
                              className={`p-1.5 ${
                                Number(item.is_active) === 1
                                  ? 'text-amber-600 hover:text-red-600'
                                  : 'text-emerald-600 hover:text-emerald-800'
                              }`}
                              title={Number(item.is_active) === 1 ? 'Deactivate' : 'Activate'}
                            >
                              <Power className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Master Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#0F2342]">
                {editing ? `Edit ${currentDef.label}` : `Add ${currentDef.label}`}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {currentDef.fields.map((f) => (
                  <div key={f.key} className={f.key === 'address' || f.key === 'description' ? 'sm:col-span-2' : ''}>
                    <label className="block font-semibold text-slate-700 mb-1">
                      {f.label} {f.required ? '*' : ''}
                    </label>
                    {f.type === 'select' && f.masterRef ? (
                      <select
                        required={f.required}
                        value={String(formState[f.key] ?? '')}
                        onChange={(e) => setFormState({ ...formState, [f.key]: e.target.value })}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">Select {f.label}</option>
                        {(masters[f.masterRef] || []).map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {String(opt.name || opt.code)}
                          </option>
                        ))}
                      </select>
                    ) : f.type === 'boolean' ? (
                      <label className="inline-flex items-center gap-2 pt-1.5">
                        <input
                          type="checkbox"
                          checked={Boolean(formState[f.key])}
                          onChange={(e) => setFormState({ ...formState, [f.key]: e.target.checked })}
                        />
                        <span>Yes</span>
                      </label>
                    ) : (
                      <input
                        type={f.type || 'text'}
                        required={f.required}
                        value={String(formState[f.key] ?? '')}
                        onChange={(e) => setFormState({ ...formState, [f.key]: e.target.value })}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                      />
                    )}
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Save Record
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
