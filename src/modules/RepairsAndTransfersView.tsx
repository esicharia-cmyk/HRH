import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, Plus, Wrench, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatDateDDMMYYYY, formatINR } from '../lib/format';
import type { AssetRecord } from '../types/ham';

export function RepairsView() {
  const { masters, hasPermission, notify } = useAuth();
  const [repairs, setRepairs] = useState<Array<Record<string, unknown>>>([]);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Record<string, unknown> | null>(null);
  const [form, setForm] = useState({
    asset_id: '',
    vendor_id: '',
    issue_description: '',
    quotation_number: '',
    estimated_cost: 0,
  });
  const [editForm, setEditForm] = useState({
    repair_status_id: '',
    actual_cost: 0,
    quotation_number: '',
    approval_status: '',
    notes: '',
  });

  async function load() {
    const [rRes, aRes] = await Promise.all([
      apiRequest<{ repairs: Array<Record<string, unknown>> }>('/api/ops/repairs'),
      apiRequest<{ assets: AssetRecord[] }>('/api/assets'),
    ]);
    setRepairs(rRes.repairs);
    setAssets(aRes.assets);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/ops/repairs', { method: 'POST', body: JSON.stringify(form) });
      notify('success', 'Repair ticket created.');
      setShowCreate(false);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to log repair');
    }
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      await apiRequest(`/api/ops/repairs/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      notify('success', 'Repair ticket updated.');
      setEditing(null);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Update failed');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Repair &amp; AMC Management</h2>
          <p className="text-xs text-slate-500">
            Track repair tickets, vendor quotations, estimated vs actual costs, and linked outward/inward passes.
          </p>
        </div>
        {hasPermission('repairs', 'create') && (
          <button
            onClick={() => {
              setForm({
                asset_id: assets[0]?.id || '',
                vendor_id: masters.vendors?.[0]?.id || '',
                issue_description: '',
                quotation_number: '',
                estimated_cost: 0,
              });
              setShowCreate(true);
            }}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Log Repair Request
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Repair No</th>
              <th className="py-2.5 px-4">Asset &amp; Dept</th>
              <th className="py-2.5 px-4">Vendor</th>
              <th className="py-2.5 px-4">Issue</th>
              <th className="py-2.5 px-4">Outward / Inward Ref</th>
              <th className="py-2.5 px-4 text-right">Est / Actual Cost</th>
              <th className="py-2.5 px-4">Repair Status</th>
              <th className="py-2.5 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {repairs.map((r) => (
              <tr key={String(r.id)} className="hover:bg-slate-50">
                <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">{String(r.repair_number)}</td>
                <td className="py-2.5 px-4">
                  <div className="font-semibold">{String(r.asset_name)}</div>
                  <div className="text-[11px] text-slate-400">
                    {String(r.asset_code)} · {String(r.department_name || '')}
                  </div>
                </td>
                <td className="py-2.5 px-4">{String(r.vendor_name || '—')}</td>
                <td className="py-2.5 px-4 max-w-xs truncate">{String(r.issue_description)}</td>
                <td className="py-2.5 px-4 font-mono text-[11px]">
                  <div>Out: {String(r.outward_pass_number || '—')}</div>
                  <div>In: {String(r.inward_pass_number || '—')}</div>
                </td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                  <div>{formatINR(Number(r.estimated_cost || 0))}</div>
                  <div className="text-[11px] text-slate-500">Act: {formatINR(Number(r.actual_cost || 0))}</div>
                </td>
                <td className="py-2.5 px-4">
                  <div className="font-semibold text-[#0D9488]">{String(r.repair_status_name || 'Logged')}</div>
                  <div className="text-[11px] text-slate-400">{String(r.approval_status)}</div>
                </td>
                <td className="py-2.5 px-4 text-right">
                  {hasPermission('repairs', 'edit') && (
                    <button
                      onClick={() => {
                        setEditing(r);
                        setEditForm({
                          repair_status_id: String(r.repair_status_id || ''),
                          actual_cost: Number(r.actual_cost || 0),
                          quotation_number: String(r.quotation_number || ''),
                          approval_status: String(r.approval_status || ''),
                          notes: '',
                        });
                      }}
                      className="px-2.5 py-1 border border-slate-200 rounded hover:bg-slate-50 inline-flex items-center gap-1"
                    >
                      <Wrench className="w-3 h-3" /> Update
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-bold text-[#0F2342]">Log Asset Repair Request</h3>
              <button onClick={() => setShowCreate(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Asset *</label>
                <select
                  required
                  value={form.asset_id}
                  onChange={(e) => setForm({ ...form, asset_id: e.target.value })}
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
                <label className="block font-semibold text-slate-700 mb-1">Assigned Vendor</label>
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
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Quotation No</label>
                  <input
                    value={form.quotation_number}
                    onChange={(e) => setForm({ ...form, quotation_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Estimated Cost (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.estimated_cost}
                    onChange={(e) => setForm({ ...form, estimated_cost: Number(e.target.value) })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Issue Description *</label>
                <textarea
                  required
                  rows={3}
                  value={form.issue_description}
                  onChange={(e) => setForm({ ...form, issue_description: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Create Repair Ticket
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h3 className="text-base font-bold text-[#0F2342] mb-4">
              Update Repair · {String(editing.repair_number)}
            </h3>
            <form onSubmit={handleUpdate} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Repair Status</label>
                <select
                  value={editForm.repair_status_id}
                  onChange={(e) => setEditForm({ ...editForm, repair_status_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(masters.repair_statuses || []).map((rs) => (
                    <option key={rs.id} value={rs.id}>
                      {rs.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Approval Decision</label>
                <select
                  value={editForm.approval_status}
                  onChange={(e) => setEditForm({ ...editForm, approval_status: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Pending Approval">Pending Approval</option>
                  <option value="Approved">Approved</option>
                  <option value="Rejected">Rejected</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Quotation No</label>
                  <input
                    value={editForm.quotation_number}
                    onChange={(e) => setEditForm({ ...editForm, quotation_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Actual Cost (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={editForm.actual_cost}
                    onChange={(e) => setEditForm({ ...editForm, actual_cost: Number(e.target.value) })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Service Notes</label>
                <input
                  value={editForm.notes}
                  onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditing(null)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Save Update
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function TransfersView() {
  const { masters, hasPermission, notify } = useAuth();
  const [transfers, setTransfers] = useState<Array<Record<string, unknown>>>([]);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    asset_id: '',
    to_department_id: '',
    to_location_id: '',
    transfer_reason_id: '',
    remarks: '',
  });

  async function load() {
    const [tRes, aRes] = await Promise.all([
      apiRequest<{ transfers: Array<Record<string, unknown>> }>('/api/ops/transfers'),
      apiRequest<{ assets: AssetRecord[] }>('/api/assets'),
    ]);
    setTransfers(tRes.transfers);
    setAssets(aRes.assets);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/ops/transfers', {
        method: 'POST',
        body: JSON.stringify({
          asset_ids: [form.asset_id],
          to_department_id: form.to_department_id,
          to_location_id: form.to_location_id || null,
          transfer_reason_id: form.transfer_reason_id,
          remarks: form.remarks,
        }),
      });
      notify('success', 'Asset transfer request submitted.');
      setShowCreate(false);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Transfer creation failed');
    }
  }

  async function handleApprove(id: string) {
    try {
      await apiRequest(`/api/ops/transfers/${id}/approve`, { method: 'POST' });
      notify('success', 'Transfer approved. Waiting receiving department acknowledgement.');
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Approval failed');
    }
  }

  async function handleAcknowledge(id: string) {
    try {
      await apiRequest(`/api/ops/transfers/${id}/acknowledge`, { method: 'POST' });
      notify('success', 'Transfer acknowledged and asset location updated.');
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Acknowledgement failed');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Asset Transfer Management</h2>
          <p className="text-xs text-slate-500">
            Department &amp; location transfers. Asset master location updates only after receiving acknowledgement.
          </p>
        </div>
        {hasPermission('transfers', 'create') && (
          <button
            onClick={() => {
              setForm({
                asset_id: assets[0]?.id || '',
                to_department_id: masters.departments?.[0]?.id || '',
                to_location_id: masters.locations?.[0]?.id || '',
                transfer_reason_id: masters.transfer_reasons?.[0]?.id || '',
                remarks: '',
              });
              setShowCreate(true);
            }}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" /> Request Transfer
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Transfer No</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4">Asset(s)</th>
              <th className="py-2.5 px-4">From → To Department</th>
              <th className="py-2.5 px-4">Reason</th>
              <th className="py-2.5 px-4">Status</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {transfers.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-400">
                  No asset transfers recorded yet.
                </td>
              </tr>
            ) : (
              transfers.map((t) => (
                <tr key={String(t.id)} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">{String(t.transfer_number)}</td>
                  <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateDDMMYYYY(String(t.transfer_date))}</td>
                  <td className="py-2.5 px-4 max-w-xs truncate">{String(t.asset_summary)}</td>
                  <td className="py-2.5 px-4">
                    {String(t.from_department_name)} → <strong>{String(t.to_department_name)}</strong>
                  </td>
                  <td className="py-2.5 px-4">{String(t.transfer_reason_name)}</td>
                  <td className="py-2.5 px-4 font-semibold text-[#0D9488]">{String(t.status)}</td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                    {t.status === 'Pending Approval' && hasPermission('transfers', 'approve') && (
                      <button
                        onClick={() => handleApprove(String(t.id))}
                        className="px-2.5 py-1 bg-[#0F2342] text-white rounded text-[11px] font-semibold"
                      >
                        Approve
                      </button>
                    )}
                    {t.status === 'Approved - Pending Handover' && (
                      <button
                        onClick={() => handleAcknowledge(String(t.id))}
                        className="px-2.5 py-1 bg-[#0D9488] text-white rounded text-[11px] font-semibold"
                      >
                        Acknowledge Receipt
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6">
            <h3 className="text-base font-bold text-[#0F2342] mb-4">Request Inter-Department Asset Transfer</h3>
            <form onSubmit={handleCreate} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Asset *</label>
                <select
                  required
                  value={form.asset_id}
                  onChange={(e) => setForm({ ...form, asset_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.asset_code} — {a.asset_name} ({a.department_name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Department *</label>
                <select
                  required
                  value={form.to_department_id}
                  onChange={(e) => setForm({ ...form, to_department_id: e.target.value })}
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
                <label className="block font-semibold text-slate-700 mb-1">New Location</label>
                <select
                  value={form.to_location_id}
                  onChange={(e) => setForm({ ...form, to_location_id: e.target.value })}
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
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Transfer Reason *</label>
                <select
                  required
                  value={form.transfer_reason_id}
                  onChange={(e) => setForm({ ...form, transfer_reason_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(masters.transfer_reasons || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
                <input
                  value={form.remarks}
                  onChange={(e) => setForm({ ...form, remarks: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Submit Transfer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
