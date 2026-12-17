import React, { useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert, Truck, XCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../lib/format';
import type { OutwardPass } from '../types/ham';

interface ApprovalQueueItem extends OutwardPass {
  purpose_name: string;
  total_qty: number;
  steps: Array<{
    id: string;
    step_sequence: number;
    approver_role_name: string;
    decision: string;
    approver_name: string | null;
    remarks: string | null;
  }>;
}

export function ApprovalsView() {
  const { user, masters, hasPermission, notify } = useAuth();
  const [queue, setQueue] = useState<ApprovalQueueItem[]>([]);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [workflows, setWorkflows] = useState<Array<Record<string, unknown>>>([]);
  const [tab, setTab] = useState<'queue' | 'history' | 'workflows'>('queue');
  const [remarksMap, setRemarksMap] = useState<Record<string, string>>({});
  const [showWfModal, setShowWfModal] = useState(false);
  const [wfForm, setWfForm] = useState({
    workflow_name: '',
    movement_type: 'Outward',
    role_ids: ['', ''],
  });

  async function load() {
    const [qRes, wRes] = await Promise.all([
      apiRequest<{ queue: ApprovalQueueItem[]; history: Array<Record<string, unknown>> }>('/api/ops/approvals/queue'),
      apiRequest<{ workflows: Array<Record<string, unknown>> }>('/api/ops/workflows').catch(() => ({ workflows: [] })),
    ]);
    setQueue(qRes.queue);
    setHistory(qRes.history);
    setWorkflows(wRes.workflows);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleDecide(recordId: string, decision: 'Approved' | 'Rejected' | 'Sent Back') {
    try {
      await apiRequest('/api/ops/approvals/decide', {
        method: 'POST',
        body: JSON.stringify({
          module: 'outward_gate_passes',
          record_id: recordId,
          decision,
          remarks: remarksMap[recordId] || '',
        }),
      });
      notify('success', `Gate pass ${decision.toLowerCase()}.`);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Approval action failed');
    }
  }

  async function handleCreateWorkflow(e: React.FormEvent) {
    e.preventDefault();
    const steps = wfForm.role_ids
      .filter(Boolean)
      .map((rid, idx) => ({ approver_role_id: rid, sequence_number: idx + 1, is_mandatory: true }));
    if (steps.length === 0) return;
    try {
      await apiRequest('/api/ops/workflows', {
        method: 'POST',
        body: JSON.stringify({
          workflow_name: wfForm.workflow_name,
          movement_type: wfForm.movement_type,
          steps,
        }),
      });
      notify('success', 'Approval workflow saved.');
      setShowWfModal(false);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create workflow');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Multi-Level Approval Management</h2>
          <p className="text-xs text-slate-500">
            Self-approval is strictly disabled. Physical outward dispatch remains locked until final sign-off.
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {[
            ['queue', `Pending Queue (${queue.length})`],
            ['history', 'Approval History'],
            ...(hasPermission('masters', 'configure') ? [['workflows', 'Workflow Master']] : []),
          ].map(([k, l]) => (
            <button
              key={k}
              onClick={() => setTab(k as typeof tab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                tab === k ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600'
              }`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      {tab === 'queue' && (
        <div className="space-y-4">
          {queue.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-400">
              No gate passes awaiting approval.
            </div>
          ) : (
            queue.map((item) => {
              const isSelf = item.requested_by === user?.id;
              const currentPending = item.steps.find((s) => s.decision === 'Pending');
              return (
                <div key={item.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#0F2342]">{item.pass_number}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-600">{item.department_name}</span>
                        <span className="text-slate-400">·</span>
                        <span className="font-medium text-[#0D9488]">{item.purpose_name}</span>
                      </div>
                      <h3 className="text-base font-bold text-[#0F2342] mt-1">
                        {item.vendor_name || item.destination_name}
                      </h3>
                      <p className="text-xs text-slate-500">
                        Requested by <strong>{item.requested_by_name}</strong> on {formatDateDDMMYYYY(item.request_date)} ·
                        Qty: <strong className="font-mono">{item.total_qty}</strong>
                      </p>
                    </div>
                    <div className="text-right text-xs">
                      <span className="text-slate-400 block">Current Required Level</span>
                      <strong className="text-[#2563EB]">
                        Step {currentPending?.step_sequence}: {currentPending?.approver_role_name}
                      </strong>
                    </div>
                  </div>

                  {/* Step Chain */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {item.steps.map((st) => (
                      <div
                        key={st.id}
                        className={`p-2.5 rounded border ${
                          st.decision === 'Approved'
                            ? 'bg-emerald-50/70 border-emerald-200'
                            : st.id === currentPending?.id
                              ? 'bg-blue-50/70 border-blue-200'
                              : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="font-semibold text-[#0F2342]">
                          {st.step_sequence}. {st.approver_role_name}
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          {st.decision} {st.approver_name ? `(${st.approver_name})` : ''}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Action Row */}
                  {hasPermission('approvals', 'approve') && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                      {isSelf ? (
                        <div className="flex items-center gap-2 text-xs text-amber-700 font-medium">
                          <ShieldAlert className="w-4 h-4" />
                          Self-approval blocked: another authorized approver must sign off this request.
                        </div>
                      ) : (
                        <>
                          <input
                            value={remarksMap[item.id] || ''}
                            onChange={(e) => setRemarksMap({ ...remarksMap, [item.id]: e.target.value })}
                            placeholder="Approval / rejection remarks (optional)..."
                            className="flex-1 min-w-[220px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleDecide(item.id, 'Sent Back')}
                              className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
                            >
                              Send Back
                            </button>
                            <button
                              onClick={() => handleDecide(item.id, 'Rejected')}
                              className="px-3 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Reject
                            </button>
                            <button
                              onClick={() => handleDecide(item.id, 'Approved')}
                              className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Approve Step
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Gate Pass</th>
                <th className="py-2.5 px-4">Step / Role</th>
                <th className="py-2.5 px-4">Decision</th>
                <th className="py-2.5 px-4">Approver</th>
                <th className="py-2.5 px-4">Remarks</th>
                <th className="py-2.5 px-4">Timestamp (IST)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((h) => (
                <tr key={String(h.id)}>
                  <td className="py-2.5 px-4 font-mono font-semibold">{String(h.pass_number || h.record_id)}</td>
                  <td className="py-2.5 px-4">
                    Step {String(h.step_sequence)} · {String(h.approver_role_name)}
                  </td>
                  <td className="py-2.5 px-4 font-semibold">{String(h.decision)}</td>
                  <td className="py-2.5 px-4">{String(h.approver_name || '—')}</td>
                  <td className="py-2.5 px-4 text-slate-500">{String(h.remarks || '—')}</td>
                  <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateTimeIST(String(h.decided_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'workflows' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#0F2342]">Configurable Approval Workflow Master</h3>
            <button
              onClick={() => setShowWfModal(true)}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D9488] rounded-lg"
            >
              Add Workflow
            </button>
          </div>
          <div className="space-y-3">
            {workflows.map((wf) => (
              <div key={String(wf.id)} className="p-4 border border-slate-200 rounded-lg text-xs">
                <div className="font-bold text-[#0F2342]">
                  {String(wf.workflow_name)} · <span className="text-[#0D9488]">{String(wf.movement_type)}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-slate-600">
                  {((wf.steps as Array<{ sequence_number: number; approver_role_name: string }>) || []).map((st) => (
                    <span key={st.sequence_number} className="px-2 py-1 bg-slate-100 rounded">
                      {st.sequence_number}. {st.approver_role_name}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {showWfModal && (
            <form onSubmit={handleCreateWorkflow} className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  placeholder="Workflow Name *"
                  value={wfForm.workflow_name}
                  onChange={(e) => setWfForm({ ...wfForm, workflow_name: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                />
                <select
                  value={wfForm.movement_type}
                  onChange={(e) => setWfForm({ ...wfForm, movement_type: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Outward">Outward</option>
                  <option value="Inward">Inward</option>
                  <option value="Transfer">Transfer</option>
                  <option value="Repair">Repair</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {wfForm.role_ids.map((rid, idx) => (
                  <select
                    key={idx}
                    value={rid}
                    onChange={(e) => {
                      const next = [...wfForm.role_ids];
                      next[idx] = e.target.value;
                      setWfForm({ ...wfForm, role_ids: next });
                    }}
                    className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Level {idx + 1} Approver Role</option>
                    {(masters.roles || []).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowWfModal(false)} className="px-3 py-1.5 border rounded">
                  Cancel
                </button>
                <button type="submit" className="px-3 py-1.5 bg-[#0D9488] text-white rounded font-semibold">
                  Save Workflow
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

export function SecurityGateView() {
  const { hasPermission, notify } = useAuth();
  const [outwardPasses, setOutwardPasses] = useState<OutwardPass[]>([]);
  const [verifyPass, setVerifyPass] = useState<OutwardPass | null>(null);
  const [gateForm, setGateForm] = useState({
    vehicle_number: '',
    driver_name: '',
    driver_mobile: '',
    security_remarks: '',
  });

  async function load() {
    const res = await apiRequest<{ passes: OutwardPass[] }>('/api/gate-passes/outward');
    setOutwardPasses(res.passes);
  }

  useEffect(() => {
    load();
  }, []);

  const readyForGate = outwardPasses.filter((p) => p.approval_status === 'Approved');
  const pendingApproval = outwardPasses.filter(
    (p) => p.approval_status === 'Pending Approval' || p.approval_status === 'In Review'
  );
  const dispatched = outwardPasses.filter((p) => p.approval_status === 'Approved & Dispatched');

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!verifyPass) return;
    try {
      await apiRequest(`/api/gate-passes/outward/${verifyPass.id}/security-verify`, {
        method: 'POST',
        body: JSON.stringify(gateForm),
      });
      notify('success', `Outward pass ${verifyPass.pass_number} verified and dispatched.`);
      setVerifyPass(null);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Verification failed');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-bold text-[#0F2342]">Security Gate Control &amp; Physical Verification</h2>
        <p className="text-xs text-slate-500">
          Security operators verify physical dispatch, vehicle, and driver details. Approved quantities are read-only.
        </p>
      </div>

      {/* Ready for Physical Dispatch */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#0F2342]">Approved Outward Passes Ready for Dispatch ({readyForGate.length})</h3>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Pass No</th>
              <th className="py-2.5 px-4">Department</th>
              <th className="py-2.5 px-4">Destination / Vendor</th>
              <th className="py-2.5 px-4 text-right">Approved Qty (Locked)</th>
              <th className="py-2.5 px-4 text-right">Gate Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {readyForGate.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-400">
                  No approved passes waiting at security gate.
                </td>
              </tr>
            ) : (
              readyForGate.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">{p.pass_number}</td>
                  <td className="py-2.5 px-4">{p.department_name}</td>
                  <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold">{p.total_outward}</td>
                  <td className="py-2.5 px-4 text-right">
                    {hasPermission('security_gate', 'verify') && (
                      <button
                        onClick={() => {
                          setVerifyPass(p);
                          setGateForm({
                            vehicle_number: p.vehicle_number || '',
                            driver_name: p.driver_name || '',
                            driver_mobile: '',
                            security_remarks: '',
                          });
                        }}
                        className="px-3 py-1.5 bg-[#0D9488] text-white font-semibold rounded-lg inline-flex items-center gap-1"
                      >
                        <Truck className="w-3.5 h-3.5" /> Verify &amp; Dispatch
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Blocked Pending Approval Passes */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="p-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-[#0F2342]">
            Pending Approval Passes — Gate Exit Locked ({pendingApproval.length})
          </h3>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Pass No</th>
              <th className="py-2.5 px-4">Department</th>
              <th className="py-2.5 px-4">Destination</th>
              <th className="py-2.5 px-4">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pendingApproval.map((p) => (
              <tr key={p.id}>
                <td className="py-2.5 px-4 font-mono">{p.pass_number}</td>
                <td className="py-2.5 px-4">{p.department_name}</td>
                <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                <td className="py-2.5 px-4 font-semibold text-[#2563EB]">{p.approval_status} (Exit Blocked)</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dispatched Log */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="p-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-[#0F2342]">Verified Outward Dispatches ({dispatched.length})</h3>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Pass No</th>
              <th className="py-2.5 px-4">Destination</th>
              <th className="py-2.5 px-4">Vehicle · Driver</th>
              <th className="py-2.5 px-4">Verified By</th>
              <th className="py-2.5 px-4">Actual Gate Exit (IST)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {dispatched.map((p) => (
              <tr key={p.id}>
                <td className="py-2.5 px-4 font-mono font-semibold">{p.pass_number}</td>
                <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                <td className="py-2.5 px-4 font-mono">
                  {p.vehicle_number || '—'} · {p.driver_name || '—'}
                </td>
                <td className="py-2.5 px-4">{p.security_verified_by_name || '—'}</td>
                <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateTimeIST(p.actual_outward_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Verify Modal */}
      {verifyPass && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h3 className="text-base font-bold text-[#0F2342] mb-1">Security Gate Outward Verification</h3>
            <p className="text-xs text-slate-500 mb-4">
              Pass <strong className="font-mono">{verifyPass.pass_number}</strong> · Approved Qty:{' '}
              <strong>{verifyPass.total_outward}</strong> (Locked)
            </p>
            <form onSubmit={handleVerify} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Vehicle Number *</label>
                <input
                  required
                  value={gateForm.vehicle_number}
                  onChange={(e) => setGateForm({ ...gateForm, vehicle_number: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Driver Name *</label>
                <input
                  required
                  value={gateForm.driver_name}
                  onChange={(e) => setGateForm({ ...gateForm, driver_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Driver Mobile</label>
                <input
                  value={gateForm.driver_mobile}
                  onChange={(e) => setGateForm({ ...gateForm, driver_mobile: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Security Remarks</label>
                <input
                  value={gateForm.security_remarks}
                  onChange={(e) => setGateForm({ ...gateForm, security_remarks: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setVerifyPass(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Confirm Physical Dispatch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
