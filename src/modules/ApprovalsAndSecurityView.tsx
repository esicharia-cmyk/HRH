import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  History,
  Paperclip,
  Plus,
  Power,
  ShieldAlert,
  Trash2,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, getAuthToken } from '../lib/api';
import { formatDateDDMMYYYY, formatDateTimeIST, formatINR } from '../lib/format';
import type { OutwardPass, OutwardPassItem } from '../types/ham';

interface ApprovalStepRow {
  id: string;
  step_sequence: number;
  approver_role_name: string;
  decision: string;
  approver_name: string | null;
  remarks: string | null;
}

interface ApprovalQueueItem extends OutwardPass {
  purpose_name: string;
  total_qty: number;
  attachments_count?: number;
  items: OutwardPassItem[];
  steps: ApprovalStepRow[];
}

interface InwardApprovalQueueItem {
  id: string;
  pass_number: string;
  inward_date: string;
  inward_time: string;
  receiving_department_id: string;
  department_name?: string | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
  received_by: string;
  received_by_name?: string | null;
  inward_type_name?: string | null;
  reference_outward_pass_id?: string | null;
  reference_outward_pass_number?: string | null;
  reference_outward_date?: string | null;
  reference_outward_department_name?: string | null;
  reference_outward_destination?: string | null;
  approval_status: string;
  remarks?: string | null;
  items: Array<{
    id: string;
    asset_name: string;
    serial_number?: string | null;
    original_outward_qty: number;
    previously_returned_qty: number;
    quantity_received: number;
    quantity_accepted: number;
    quantity_rejected: number;
    remaining_pending_qty: number;
    condition_on_return?: string | null;
  }>;
  steps: ApprovalStepRow[];
}

interface ApprovalContextData {
  attachments: Array<{
    id: string;
    file_name: string;
    document_type?: string | null;
    file_size?: number | null;
    created_at?: string;
  }>;
  assetHistory: Array<{
    event_type: string;
    reference_no: string;
    event_date: string | null;
    asset_name?: string | null;
    classification: string;
    summary: string;
    status?: string | null;
  }>;
  previousGatePasses: Array<{
    id: string;
    pass_number: string;
    outward_date: string;
    destination_name: string;
    approval_status: string;
    return_status?: string;
  }>;
  departmentMovementHistory: Array<{
    direction: string;
    pass_number: string;
    movement_date: string;
    department_name?: string | null;
    counterparty: string;
    approval_status: string;
    return_status?: string;
  }>;
}

interface WorkflowStepDraft {
  approver_role_id: string;
  approver_department_id: string;
  is_mandatory: boolean;
}

interface WorkflowItem {
  id: string;
  workflow_name: string;
  movement_type: string;
  department_id?: string | null;
  department_name?: string | null;
  asset_category_id?: string | null;
  category_name?: string | null;
  is_active?: boolean | number;
  steps?: Array<{
    id: string;
    sequence_number: number;
    approver_role_id: string;
    approver_role_name: string;
    approver_department_id?: string | null;
    approver_department_name?: string | null;
    is_mandatory?: boolean | number;
  }>;
}

export function ApprovalsView() {
  const { user, masters, hasPermission, notify } = useAuth();
  const [queue, setQueue] = useState<ApprovalQueueItem[]>([]);
  const [inwardQueue, setInwardQueue] = useState<InwardApprovalQueueItem[]>([]);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [workflows, setWorkflows] = useState<WorkflowItem[]>([]);
  const [tab, setTab] = useState<'queue' | 'inward_queue' | 'history' | 'workflows'>('queue');
  const [remarksMap, setRemarksMap] = useState<Record<string, string>>({});
  const [showWfModal, setShowWfModal] = useState(false);
  const [editingWfId, setEditingWfId] = useState<string | null>(null);
  const [savingWf, setSavingWf] = useState(false);

  // Inspection Context Modal
  const [contextModal, setContextModal] = useState<{
    passNumber: string;
    activeTab: 'attachments' | 'assetHistory' | 'previousPasses' | 'deptHistory';
    loading: boolean;
    data: ApprovalContextData | null;
  } | null>(null);

  const [wfForm, setWfForm] = useState<{
    workflow_name: string;
    movement_type: string;
    department_id: string;
    asset_category_id: string;
    is_active: boolean;
    steps: WorkflowStepDraft[];
  }>({
    workflow_name: '',
    movement_type: 'Outward',
    department_id: '',
    asset_category_id: '',
    is_active: true,
    steps: [
      { approver_role_id: '', approver_department_id: '', is_mandatory: true },
      { approver_role_id: '', approver_department_id: '', is_mandatory: true },
    ],
  });

  async function load() {
    const [qRes, wRes] = await Promise.all([
      apiRequest<{
        queue: ApprovalQueueItem[];
        inwardQueue?: InwardApprovalQueueItem[];
        history: Array<Record<string, unknown>>;
      }>('/api/ops/approvals/queue'),
      apiRequest<{ workflows: WorkflowItem[] }>('/api/ops/workflows').catch(() => ({ workflows: [] })),
    ]);
    setQueue(qRes.queue || []);
    setInwardQueue(qRes.inwardQueue || []);
    setHistory(qRes.history || []);
    setWorkflows(wRes.workflows || []);
  }

  useEffect(() => {
    load();
  }, []);

  async function handleDecide(
    module: 'outward_gate_passes' | 'inward_gate_passes',
    recordId: string,
    decision: 'Approved' | 'Rejected' | 'Sent Back'
  ) {
    try {
      await apiRequest('/api/ops/approvals/decide', {
        method: 'POST',
        body: JSON.stringify({
          module,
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

  async function openInspectionContext(
    module: 'outward_gate_passes' | 'inward_gate_passes',
    recordId: string,
    passNumber: string,
    activeTab: 'attachments' | 'assetHistory' | 'previousPasses' | 'deptHistory'
  ) {
    setContextModal({ passNumber, activeTab, loading: true, data: null });
    try {
      const data = await apiRequest<ApprovalContextData>(`/api/ops/approvals/context/${module}/${recordId}`);
      setContextModal({ passNumber, activeTab, loading: false, data });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load inspection context');
      setContextModal(null);
    }
  }

  async function downloadDocument(docId: string, fileName: string) {
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/assets/documents/${docId}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to download attachment');
    }
  }

  function openNewWorkflowModal() {
    setEditingWfId(null);
    setWfForm({
      workflow_name: '',
      movement_type: 'Outward',
      department_id: '',
      asset_category_id: '',
      is_active: true,
      steps: [
        { approver_role_id: '', approver_department_id: '', is_mandatory: true },
        { approver_role_id: '', approver_department_id: '', is_mandatory: true },
      ],
    });
    setShowWfModal(true);
  }

  function openEditWorkflowModal(wf: WorkflowItem) {
    setEditingWfId(wf.id);
    const sortedSteps = [...(wf.steps || [])].sort((a, b) => a.sequence_number - b.sequence_number);
    setWfForm({
      workflow_name: wf.workflow_name || '',
      movement_type: wf.movement_type || 'Outward',
      department_id: wf.department_id || '',
      asset_category_id: wf.asset_category_id || '',
      is_active: wf.is_active !== false && wf.is_active !== 0,
      steps:
        sortedSteps.length > 0
          ? sortedSteps.map((s) => ({
              approver_role_id: s.approver_role_id || '',
              approver_department_id: s.approver_department_id || '',
              is_mandatory: s.is_mandatory !== false && s.is_mandatory !== 0,
            }))
          : [{ approver_role_id: '', approver_department_id: '', is_mandatory: true }],
    });
    setShowWfModal(true);
  }

  function addWorkflowStep() {
    setWfForm((prev) => ({
      ...prev,
      steps: [...prev.steps, { approver_role_id: '', approver_department_id: '', is_mandatory: true }],
    }));
  }

  function removeWorkflowStep(idx: number) {
    setWfForm((prev) => ({
      ...prev,
      steps: prev.steps.length > 1 ? prev.steps.filter((_, i) => i !== idx) : prev.steps,
    }));
  }

  function moveWorkflowStep(idx: number, dir: -1 | 1) {
    setWfForm((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.steps.length) return prev;
      const next = [...prev.steps];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return { ...prev, steps: next };
    });
  }

  async function handleSaveWorkflow(e: React.FormEvent) {
    e.preventDefault();
    const steps = wfForm.steps
      .filter((s) => s.approver_role_id)
      .map((s, idx) => ({
        approver_role_id: s.approver_role_id,
        approver_department_id: s.approver_department_id || null,
        sequence_number: idx + 1,
        is_mandatory: s.is_mandatory,
      }));
    if (steps.length === 0) {
      notify('error', 'Select at least one approver role.');
      return;
    }
    setSavingWf(true);
    try {
      const payload = {
        workflow_name: wfForm.workflow_name,
        movement_type: wfForm.movement_type,
        department_id: wfForm.department_id || null,
        asset_category_id: wfForm.asset_category_id || null,
        is_active: wfForm.is_active,
        steps,
      };
      if (editingWfId) {
        await apiRequest(`/api/ops/workflows/${editingWfId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        notify('success', 'Approval workflow updated.');
      } else {
        await apiRequest('/api/ops/workflows', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        notify('success', 'Approval workflow created.');
      }
      setShowWfModal(false);
      setEditingWfId(null);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save workflow');
    } finally {
      setSavingWf(false);
    }
  }

  async function handleToggleWorkflowStatus(wf: WorkflowItem) {
    const currentlyActive = wf.is_active !== false && wf.is_active !== 0;
    try {
      await apiRequest(`/api/ops/workflows/${wf.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !currentlyActive }),
      });
      notify('success', `${wf.workflow_name} ${currentlyActive ? 'deactivated' : 'activated'}.`);
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update workflow status');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Multi-Level Approval Management</h2>
          <p className="text-xs text-slate-500">
            Inspect full outward/inward line items, expected returns, attachments, and asset history before sign-off.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {[
            ['queue', `Outward Queue (${queue.length})`],
            ['inward_queue', `Inward Queue (${inwardQueue.length})`],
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

      {/* TAB 1: OUTWARD APPROVAL QUEUE */}
      {tab === 'queue' && (
        <div className="space-y-5">
          {queue.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-400">
              No outward gate passes awaiting approval.
            </div>
          ) : (
            queue.map((item) => {
              const isSelf = item.requested_by === user?.id;
              const currentPending = item.steps.find((s) => s.decision === 'Pending');
              const items = item.items || [];
              const returnableItems = items.filter((i) => i.movement_classification !== 'non_returnable');
              const nonReturnableItems = items.filter((i) => i.movement_classification === 'non_returnable');
              const isMixed = returnableItems.length > 0 && nonReturnableItems.length > 0;
              const hasDisposal = nonReturnableItems.some((i) =>
                ['disposal', 'scrap', 'write', 'donat', 'sale'].some((kw) =>
                  `${i.non_returnable_purpose || ''} ${i.purpose_name || ''}`.toLowerCase().includes(kw)
                )
              );

              return (
                <div key={item.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  {/* Card Header */}
                  <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-slate-100">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#0F2342]">{item.pass_number}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">{item.department_name}</span>
                        <span className="text-slate-300">·</span>
                        <span className="font-medium text-[#0D9488]">{item.purpose_name}</span>
                        <span className="text-slate-300">·</span>
                        <span
                          className={`font-semibold ${
                            isMixed
                              ? 'text-amber-700'
                              : nonReturnableItems.length > 0
                                ? 'text-slate-700'
                                : 'text-[#0D9488]'
                          }`}
                        >
                          {item.movement_category ||
                            (isMixed
                              ? 'Mixed (Returnable + Non-Returnable)'
                              : nonReturnableItems.length > 0
                                ? 'Non-Returnable'
                                : 'Returnable')}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-[#0F2342] mt-1">
                        {item.vendor_name || item.destination_name}
                      </h3>
                      <p className="text-xs text-slate-500">
                        Requested by <strong>{item.requested_by_name}</strong> on{' '}
                        <span className="font-mono">{formatDateDDMMYYYY(item.request_date)}</span> · Outward Date:{' '}
                        <span className="font-mono">{formatDateDDMMYYYY(item.outward_date)}</span>
                      </p>
                    </div>
                    <div className="text-right text-xs">
                      <span className="text-slate-400 block">Current Required Level</span>
                      <strong className="text-[#2563EB]">
                        Step {currentPending?.step_sequence}: {currentPending?.approver_role_name}
                      </strong>
                    </div>
                  </div>

                  {/* Mixed / Non-Returnable Warning Banner */}
                  {(isMixed || hasDisposal || nonReturnableItems.length > 0) && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-xs text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <strong>
                          {isMixed
                            ? 'Mixed Classification Transaction:'
                            : hasDisposal
                              ? 'Permanent Asset Disposal / Transfer Approval:'
                              : 'Non-Returnable Outward Movement:'}
                        </strong>{' '}
                        {nonReturnableItems.length} item line(s) ({item.total_non_returnable_qty ?? 0} qty) will leave
                        the hospital permanently without return tracking. Verify Section A &amp; Section B carefully
                        before approving.
                      </div>
                    </div>
                  )}

                  {/* Summary Metrics Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-500 block">Total Outward Qty</span>
                      <strong className="font-mono tabular-nums text-sm text-[#0F2342]">
                        {item.total_outward ?? item.total_qty}
                      </strong>
                    </div>
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-500 block">Returnable Qty</span>
                      <strong className="font-mono tabular-nums text-sm text-[#0D9488]">
                        {item.total_returnable_qty ?? returnableItems.reduce((s, i) => s + Number(i.quantity_outward), 0)}
                      </strong>
                    </div>
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-500 block">Non-Returnable Qty</span>
                      <strong className="font-mono tabular-nums text-sm text-amber-700">
                        {item.total_non_returnable_qty ??
                          nonReturnableItems.reduce((s, i) => s + Number(i.quantity_outward), 0)}
                      </strong>
                    </div>
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-500 block">Expected Inward Qty</span>
                      <strong className="font-mono tabular-nums text-sm text-[#16A34A]">
                        {item.total_expected_return_qty ??
                          returnableItems.reduce((s, i) => s + Number(i.quantity_outward), 0)}
                      </strong>
                    </div>
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <span className="text-[11px] text-slate-500 block">Supporting Docs</span>
                      <strong className="font-mono tabular-nums text-sm text-[#0F2342]">
                        {item.attachments_count ?? 0} file(s)
                      </strong>
                    </div>
                  </div>

                  {/* Section A: Outward Movement Details */}
                  <div className="space-y-1.5 text-xs">
                    <h4 className="font-bold text-[#0F2342]">Section A: Outward Movement Details</h4>
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Item</th>
                            <th className="py-2 px-3">Asset Code</th>
                            <th className="py-2 px-3 text-right">Qty</th>
                            <th className="py-2 px-3">Classification</th>
                            <th className="py-2 px-3">Purpose / Reason</th>
                            <th className="py-2 px-3">Destination</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {items.map((it) => {
                            const isNonRet = it.movement_classification === 'non_returnable';
                            return (
                              <tr key={it.id}>
                                <td className="py-2 px-3 font-medium text-[#0F2342]">
                                  {it.asset_name}
                                  {it.serial_number && (
                                    <span className="block text-[11px] font-mono text-slate-400">
                                      SN: {it.serial_number}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-500">{it.asset_code || '—'}</td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">
                                  {it.quantity_outward} {it.unit || ''}
                                </td>
                                <td
                                  className={`py-2 px-3 font-semibold ${
                                    isNonRet ? 'text-amber-700' : 'text-[#0D9488]'
                                  }`}
                                >
                                  {isNonRet ? 'Non-Returnable' : 'Returnable'}
                                </td>
                                <td className="py-2 px-3">
                                  {isNonRet ? it.non_returnable_purpose || it.purpose_name : it.purpose_name || item.purpose_name}
                                  {isNonRet && it.non_returnable_reason && (
                                    <span className="block text-[11px] text-slate-500">{it.non_returnable_reason}</span>
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  {it.destination_name || it.vendor_name || item.vendor_name || item.destination_name}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Section B: Expected Inward Movement (Planned Summary) */}
                  <div className="space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-[#0F2342]">Section B: Expected Inward Movement (Planned Return)</h4>
                      <span className="text-[11px] text-slate-400">
                        Planned return summary only. Actual inward receipts are recorded in Inward Gate Pass.
                      </span>
                    </div>
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Item</th>
                            <th className="py-2 px-3 text-right">Outward Qty</th>
                            <th className="py-2 px-3 text-right">Expected Return Qty</th>
                            <th className="py-2 px-3">Expected Return Date</th>
                            <th className="py-2 px-3">Notes / Valuation</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {items.map((it) => {
                            const isNonRet = it.movement_classification === 'non_returnable';
                            return (
                              <tr key={it.id}>
                                <td className="py-2 px-3 font-medium">{it.asset_name}</td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  {it.quantity_outward}
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                                  {isNonRet
                                    ? 'Not Applicable'
                                    : it.expected_return_quantity ?? it.quantity_outward}
                                </td>
                                <td className="py-2 px-3 font-mono tabular-nums">
                                  {isNonRet ? (
                                    <span className="text-slate-400 font-sans">Not Applicable</span>
                                  ) : (
                                    formatDateDDMMYYYY(it.expected_return_date || item.expected_return_date)
                                  )}
                                </td>
                                <td className="py-2 px-3 text-slate-500">
                                  {isNonRet
                                    ? it.estimated_value
                                      ? `Est. Value: ${formatINR(Number(it.estimated_value))}`
                                      : 'Permanent Outward'
                                    : it.expected_return_remarks || it.condition_before_outward || '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Quick Inspection Buttons */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('outward_gate_passes', item.id, item.pass_number, 'attachments')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-[#0D9488]" /> View Attachments (
                      {item.attachments_count ?? 0})
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('outward_gate_passes', item.id, item.pass_number, 'assetHistory')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <History className="w-3.5 h-3.5 text-[#0D9488]" /> View Asset History
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('outward_gate_passes', item.id, item.pass_number, 'previousPasses')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#0D9488]" /> View Previous Gate Passes
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('outward_gate_passes', item.id, item.pass_number, 'deptHistory')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <Building2 className="w-3.5 h-3.5 text-[#0D9488]" /> View Dept Movement History
                    </button>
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
                              onClick={() => handleDecide('outward_gate_passes', item.id, 'Sent Back')}
                              className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
                            >
                              Send Back for Correction
                            </button>
                            <button
                              onClick={() => handleDecide('outward_gate_passes', item.id, 'Rejected')}
                              className="px-3 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Reject
                            </button>
                            <button
                              onClick={() => handleDecide('outward_gate_passes', item.id, 'Approved')}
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

      {/* TAB 2: INWARD APPROVAL QUEUE */}
      {tab === 'inward_queue' && (
        <div className="space-y-5">
          {inwardQueue.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-xs text-slate-400">
              No inward gate passes awaiting approval.
            </div>
          ) : (
            inwardQueue.map((igp) => {
              const isSelf = igp.received_by === user?.id;
              const currentPending = igp.steps.find((s) => s.decision === 'Pending');
              return (
                <div key={igp.id} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-slate-100">
                    <div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#0F2342]">{igp.pass_number}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-[#0D9488] font-semibold">{igp.inward_type_name || 'Inward'}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">{igp.department_name}</span>
                      </div>
                      <h3 className="text-base font-bold text-[#0F2342] mt-1">
                        {igp.vendor_name || igp.reference_outward_destination || 'Direct Receipt'}
                      </h3>
                      <p className="text-xs text-slate-500">
                        Received by <strong>{igp.received_by_name}</strong> on{' '}
                        <span className="font-mono">
                          {formatDateDDMMYYYY(igp.inward_date)} · {igp.inward_time}
                        </span>
                      </p>
                    </div>
                    <div className="text-right text-xs">
                      <span className="text-slate-400 block">Current Required Level</span>
                      <strong className="text-[#2563EB]">
                        Step {currentPending?.step_sequence}: {currentPending?.approver_role_name}
                      </strong>
                    </div>
                  </div>

                  {/* Original Outward Details */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                    <div>
                      <span className="text-slate-400 block">Original Outward Pass</span>
                      <strong className="font-mono text-[#0F2342]">
                        {igp.reference_outward_pass_number || 'Standalone Inward'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Original Outward Date</span>
                      <strong className="font-mono">
                        {igp.reference_outward_date ? formatDateDDMMYYYY(igp.reference_outward_date) : '—'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Outward Department</span>
                      <strong>{igp.reference_outward_department_name || igp.department_name || '—'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Vendor / Destination</span>
                      <strong>{igp.vendor_name || igp.reference_outward_destination || '—'}</strong>
                    </div>
                  </div>

                  {/* Inward Comparison Table */}
                  <div className="overflow-x-auto border border-slate-200 rounded-lg text-xs">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Item / Serial</th>
                          <th className="py-2 px-3 text-right">Orig. Outward</th>
                          <th className="py-2 px-3 text-right">Prev. Returned</th>
                          <th className="py-2 px-3 text-right">Curr. Received</th>
                          <th className="py-2 px-3 text-right">Accepted</th>
                          <th className="py-2 px-3 text-right">Rejected</th>
                          <th className="py-2 px-3 text-right">Rem. Pending</th>
                          <th className="py-2 px-3">Physical Condition</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {igp.items.map((it) => (
                          <tr key={it.id}>
                            <td className="py-2 px-3 font-medium">
                              {it.asset_name}
                              {it.serial_number && (
                                <span className="block text-[11px] font-mono text-slate-400">
                                  SN: {it.serial_number}
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              {it.original_outward_qty}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              {it.previously_returned_qty}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">
                              {it.quantity_received}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#16A34A] font-bold">
                              {it.quantity_accepted}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#DC2626]">
                              {it.quantity_rejected}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#D97706]">
                              {it.remaining_pending_qty}
                            </td>
                            <td className="py-2 px-3">{it.condition_on_return || 'Good'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Quick Inspection Buttons */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('inward_gate_passes', igp.id, igp.pass_number, 'attachments')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-[#0D9488]" /> View Attachments
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('inward_gate_passes', igp.id, igp.pass_number, 'assetHistory')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <History className="w-3.5 h-3.5 text-[#0D9488]" /> View Asset History
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openInspectionContext('inward_gate_passes', igp.id, igp.pass_number, 'deptHistory')
                      }
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md inline-flex items-center gap-1.5 font-medium text-[#0F2342]"
                    >
                      <Building2 className="w-3.5 h-3.5 text-[#0D9488]" /> Dept Movement History
                    </button>
                  </div>

                  {/* Step Chain */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {igp.steps.map((st) => (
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
                          Self-approval blocked: another authorized approver must sign off this inward receipt.
                        </div>
                      ) : (
                        <>
                          <input
                            value={remarksMap[igp.id] || ''}
                            onChange={(e) => setRemarksMap({ ...remarksMap, [igp.id]: e.target.value })}
                            placeholder="Inward approval / rejection remarks..."
                            className="flex-1 min-w-[220px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleDecide('inward_gate_passes', igp.id, 'Sent Back')}
                              className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50"
                            >
                              Send Back for Correction
                            </button>
                            <button
                              onClick={() => handleDecide('inward_gate_passes', igp.id, 'Rejected')}
                              className="px-3 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Reject
                            </button>
                            <button
                              onClick={() => handleDecide('inward_gate_passes', igp.id, 'Approved')}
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

      {/* TAB 3: HISTORY */}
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

      {/* TAB 4: WORKFLOW MASTER */}
      {tab === 'workflows' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#0F2342]">Configurable Approval Workflow Master</h3>
              <p className="text-xs text-slate-500">
                Define department-specific or hospital-wide multi-level approval chains for gate passes, repairs, and transfers.
              </p>
            </div>
            <button
              type="button"
              onClick={openNewWorkflowModal}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Add Workflow
            </button>
          </div>

          <div className="space-y-3">
            {workflows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg">
                No custom workflows configured yet. Click <strong>Add Workflow</strong> to define approval steps.
              </div>
            ) : (
              workflows.map((wf) => {
                const isActive = wf.is_active !== false && wf.is_active !== 0;
                const sortedSteps = [...(wf.steps || [])].sort((a, b) => a.sequence_number - b.sequence_number);
                return (
                  <div
                    key={wf.id}
                    className={`p-4 border rounded-lg text-xs transition-colors ${
                      isActive ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/70 opacity-80'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-[#0F2342]">{wf.workflow_name}</span>
                          <span className="text-slate-300">·</span>
                          <span className="font-semibold text-[#0D9488]">{wf.movement_type}</span>
                          <span className="text-slate-300">·</span>
                          <span className={`font-semibold ${isActive ? 'text-[#16A34A]' : 'text-slate-400'}`}>
                            {isActive ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Scope: {wf.department_name || 'All Departments'} · {wf.category_name || 'All Asset Categories'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditWorkflowModal(wf)}
                          className="px-2.5 py-1.5 text-xs font-semibold text-[#0F2342] border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleWorkflowStatus(wf)}
                          className={`px-2.5 py-1.5 text-xs font-semibold border rounded-md inline-flex items-center gap-1 ${
                            isActive
                              ? 'border-amber-200 text-amber-700 hover:bg-amber-50'
                              : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" /> {isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-700">
                      {sortedSteps.map((st) => (
                        <span key={st.id || st.sequence_number} className="px-2.5 py-1 bg-slate-100 border border-slate-200 rounded">
                          <strong>{st.sequence_number}.</strong> {st.approver_role_name}
                          {st.approver_department_name ? ` (${st.approver_department_name})` : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {showWfModal && (
            <form onSubmit={handleSaveWorkflow} className="p-5 bg-slate-50 border border-slate-200 rounded-lg space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-[#0F2342]">
                  {editingWfId ? 'Edit Approval Workflow' : 'Create Approval Workflow'}
                </h4>
                <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={wfForm.is_active}
                    onChange={(e) => setWfForm({ ...wfForm, is_active: e.target.checked })}
                  />
                  Workflow Active
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Workflow Name *</label>
                  <input
                    required
                    placeholder="e.g. Biomedical Repair Outward"
                    value={wfForm.workflow_name}
                    onChange={(e) => setWfForm({ ...wfForm, workflow_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Movement Type *</label>
                  <select
                    value={wfForm.movement_type}
                    onChange={(e) => setWfForm({ ...wfForm, movement_type: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Outward">Outward</option>
                    <option value="Inward">Inward</option>
                    <option value="Transfer">Transfer</option>
                    <option value="Repair">Repair</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Target Department (Optional)</label>
                  <select
                    value={wfForm.department_id}
                    onChange={(e) => setWfForm({ ...wfForm, department_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">All Departments</option>
                    {(masters.departments || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Asset Category (Optional)</label>
                  <select
                    value={wfForm.asset_category_id}
                    onChange={(e) => setWfForm({ ...wfForm, asset_category_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">All Asset Categories</option>
                    {(masters.asset_categories || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#0F2342]">Sequential Approval Levels</span>
                  <button
                    type="button"
                    onClick={addWorkflowStep}
                    className="px-2.5 py-1 text-[11px] font-semibold text-[#0D9488] border border-[#0D9488] rounded hover:bg-teal-50 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add Level
                  </button>
                </div>

                {wfForm.steps.map((step, idx) => (
                  <div key={idx} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-white p-2.5 border border-slate-200 rounded-lg">
                    <div className="md:col-span-1 font-mono font-bold text-[#0F2342]">Step {idx + 1}</div>
                    <div className="md:col-span-5">
                      <select
                        required
                        value={step.approver_role_id}
                        onChange={(e) => {
                          const next = [...wfForm.steps];
                          next[idx] = { ...next[idx], approver_role_id: e.target.value };
                          setWfForm({ ...wfForm, steps: next });
                        }}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select Approver Role *</option>
                        {(masters.roles || []).map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-3">
                      <select
                        value={step.approver_department_id}
                        onChange={(e) => {
                          const next = [...wfForm.steps];
                          next[idx] = { ...next[idx], approver_department_id: e.target.value };
                          setWfForm({ ...wfForm, steps: next });
                        }}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Any Department</option>
                        {(masters.departments || []).map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-600">
                        <input
                          type="checkbox"
                          checked={step.is_mandatory}
                          onChange={(e) => {
                            const next = [...wfForm.steps];
                            next[idx] = { ...next[idx], is_mandatory: e.target.checked };
                            setWfForm({ ...wfForm, steps: next });
                          }}
                        />
                        Mandatory
                      </label>
                    </div>
                    <div className="md:col-span-1 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveWorkflowStep(idx, -1)}
                        className="p-1 text-slate-400 hover:text-[#0F2342] disabled:opacity-30"
                        title="Move Up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === wfForm.steps.length - 1}
                        onClick={() => moveWorkflowStep(idx, 1)}
                        className="p-1 text-slate-400 hover:text-[#0F2342] disabled:opacity-30"
                        title="Move Down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={wfForm.steps.length <= 1}
                        onClick={() => removeWorkflowStep(idx)}
                        className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                        title="Remove Step"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowWfModal(false);
                    setEditingWfId(null);
                  }}
                  className="px-3.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingWf}
                  className="px-4 py-1.5 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-lg font-semibold disabled:opacity-60"
                >
                  {savingWf ? 'Saving...' : editingWfId ? 'Update Workflow' : 'Save Workflow'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* APPROVAL INSPECTION CONTEXT MODAL */}
      {contextModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[88vh] overflow-y-auto space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <p className="font-mono text-[#0D9488] font-semibold">{contextModal.passNumber}</p>
                <h3 className="text-base font-bold text-[#0F2342]">Approver Inspection &amp; Movement Context</h3>
              </div>
              <button onClick={() => setContextModal(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 p-1 bg-slate-100 rounded-lg">
              {[
                ['attachments', `Attachments (${contextModal.data?.attachments.length ?? 0})`],
                ['assetHistory', `Asset History (${contextModal.data?.assetHistory.length ?? 0})`],
                ['previousPasses', `Previous Vendor Passes (${contextModal.data?.previousGatePasses.length ?? 0})`],
                ['deptHistory', `Dept Movement History (${contextModal.data?.departmentMovementHistory.length ?? 0})`],
              ].map(([k, l]) => (
                <button
                  key={k}
                  onClick={() =>
                    setContextModal((prev) =>
                      prev ? { ...prev, activeTab: k as typeof contextModal.activeTab } : null
                    )
                  }
                  className={`px-3 py-1.5 rounded-md font-semibold ${
                    contextModal.activeTab === k ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>

            {contextModal.loading || !contextModal.data ? (
              <div className="py-10 text-center text-slate-400">Loading inspection context...</div>
            ) : (
              <>
                {contextModal.activeTab === 'attachments' && (
                  <div className="space-y-2">
                    {contextModal.data.attachments.length === 0 ? (
                      <p className="text-slate-400 py-6 text-center">No supporting documents attached.</p>
                    ) : (
                      contextModal.data.attachments.map((doc) => (
                        <div
                          key={doc.id}
                          className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-lg"
                        >
                          <div>
                            <div className="font-semibold text-[#0F2342]">{doc.file_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {doc.document_type || 'Supporting Doc'}
                              {doc.file_size ? ` · ${Math.round(doc.file_size / 1024)} KB` : ''}
                            </div>
                          </div>
                          <button
                            onClick={() => downloadDocument(doc.id, doc.file_name)}
                            className="px-3 py-1.5 bg-[#0D9488] text-white font-semibold rounded-lg inline-flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" /> Download
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {contextModal.activeTab === 'assetHistory' && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Ref No</th>
                          <th className="py-2 px-3">Type</th>
                          <th className="py-2 px-3">Summary</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {contextModal.data.assetHistory.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-400">
                              No prior asset movement or repair history found.
                            </td>
                          </tr>
                        ) : (
                          contextModal.data.assetHistory.map((ev, i) => (
                            <tr key={i}>
                              <td className="py-2 px-3 font-mono">{formatDateDDMMYYYY(ev.event_date)}</td>
                              <td className="py-2 px-3 font-mono font-semibold">{ev.reference_no}</td>
                              <td className="py-2 px-3">{ev.event_type}</td>
                              <td className="py-2 px-3">{ev.summary}</td>
                              <td className="py-2 px-3">{ev.status || '—'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {contextModal.activeTab === 'previousPasses' && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Pass No</th>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Destination</th>
                          <th className="py-2 px-3">Approval</th>
                          <th className="py-2 px-3">Return Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {contextModal.data.previousGatePasses.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-400">
                              No previous gate passes found for this vendor.
                            </td>
                          </tr>
                        ) : (
                          contextModal.data.previousGatePasses.map((gp) => (
                            <tr key={gp.id}>
                              <td className="py-2 px-3 font-mono font-semibold">{gp.pass_number}</td>
                              <td className="py-2 px-3 font-mono">{formatDateDDMMYYYY(gp.outward_date)}</td>
                              <td className="py-2 px-3">{gp.destination_name}</td>
                              <td className="py-2 px-3">{gp.approval_status}</td>
                              <td className="py-2 px-3">{gp.return_status || '—'}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {contextModal.activeTab === 'deptHistory' && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Direction</th>
                          <th className="py-2 px-3">Pass No</th>
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Counterparty</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {contextModal.data.departmentMovementHistory.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-400">
                              No prior department movements found.
                            </td>
                          </tr>
                        ) : (
                          contextModal.data.departmentMovementHistory.map((dm, i) => (
                            <tr key={i}>
                              <td className="py-2 px-3 font-semibold">{dm.direction}</td>
                              <td className="py-2 px-3 font-mono">{dm.pass_number}</td>
                              <td className="py-2 px-3 font-mono">{formatDateDDMMYYYY(dm.movement_date)}</td>
                              <td className="py-2 px-3">{dm.counterparty}</td>
                              <td className="py-2 px-3">{dm.approval_status}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface SecurityVerifyItemState {
  id: string;
  asset_name: string;
  serial_number?: string | null;
  movement_classification?: string;
  quantity_outward: number;
  verified_qty: number;
  serial_confirmed: boolean;
  remarks: string;
}

export function SecurityGateView() {
  const { hasPermission, notify } = useAuth();
  const [outwardPasses, setOutwardPasses] = useState<OutwardPass[]>([]);
  const [verifyPass, setVerifyPass] = useState<OutwardPass | null>(null);
  const [verifyItems, setVerifyItems] = useState<SecurityVerifyItemState[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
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

  async function openVerifyModal(p: OutwardPass) {
    setVerifyPass(p);
    setGateForm({
      vehicle_number: p.vehicle_number || '',
      driver_name: p.driver_name || '',
      driver_mobile: '',
      security_remarks: '',
    });
    setLoadingItems(true);
    try {
      const detail = await apiRequest<{ pass: OutwardPass; items: OutwardPassItem[] }>(
        `/api/gate-passes/outward/${p.id}`
      );
      setVerifyItems(
        (detail.items || []).map((it) => ({
          id: it.id,
          asset_name: it.asset_name,
          serial_number: it.serial_number,
          movement_classification: it.movement_classification || 'returnable',
          quantity_outward: Number(it.quantity_outward),
          verified_qty: Number(it.quantity_outward),
          serial_confirmed: true,
          remarks: '',
        }))
      );
    } catch {
      setVerifyItems([]);
    } finally {
      setLoadingItems(false);
    }
  }

  const hasQtyMismatch = verifyItems.some((it) => Number(it.verified_qty) !== Number(it.quantity_outward));

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!verifyPass) return;
    try {
      await apiRequest(`/api/gate-passes/outward/${verifyPass.id}/security-verify`, {
        method: 'POST',
        body: JSON.stringify({
          ...gateForm,
          verified_items: verifyItems.map((it) => ({
            id: it.id,
            verified_qty: Number(it.verified_qty),
            serial_confirmed: it.serial_confirmed,
            remarks: it.remarks,
          })),
        }),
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
          Security operators verify physical dispatch, Returnable vs Non-Returnable item counts, vehicle, and driver details.
        </p>
      </div>

      {/* Ready for Physical Dispatch */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <div className="p-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#0F2342]">
            Approved Outward Passes Ready for Dispatch ({readyForGate.length})
          </h3>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4">Pass No</th>
              <th className="py-2.5 px-4">Department</th>
              <th className="py-2.5 px-4">Classification</th>
              <th className="py-2.5 px-4">Destination / Vendor</th>
              <th className="py-2.5 px-4 text-right">Approved Qty (Locked)</th>
              <th className="py-2.5 px-4 text-right">Gate Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {readyForGate.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-400">
                  No approved passes waiting at security gate.
                </td>
              </tr>
            ) : (
              readyForGate.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">{p.pass_number}</td>
                  <td className="py-2.5 px-4">{p.department_name}</td>
                  <td className="py-2.5 px-4 font-medium">{p.movement_category || 'Returnable'}</td>
                  <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold">{p.total_outward}</td>
                  <td className="py-2.5 px-4 text-right">
                    {hasPermission('security_gate', 'verify') && (
                      <button
                        onClick={() => openVerifyModal(p)}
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
              <th className="py-2.5 px-4">Classification</th>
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
                <td className="py-2.5 px-4">{p.movement_category || 'Returnable'}</td>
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-[#0F2342] mb-1">Security Gate Outward Verification</h3>
            <p className="text-xs text-slate-500 mb-4">
              Pass <strong className="font-mono">{verifyPass.pass_number}</strong> · Approved Total Qty:{' '}
              <strong>{verifyPass.total_outward}</strong> · Classification:{' '}
              <strong>{verifyPass.movement_category || 'Returnable'}</strong>
            </p>
            <form onSubmit={handleVerify} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
              </div>

              {/* Per-Item Physical Verification Checklist */}
              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-[#0F2342]">Physical Line-Item Verification Checklist</h4>
                  <span className="text-[11px] text-slate-400">Must match approved quantities exactly</span>
                </div>
                {loadingItems ? (
                  <p className="text-slate-400 py-3">Loading line items...</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3">Classification</th>
                          <th className="py-2 px-3 text-right">Approved Qty</th>
                          <th className="py-2 px-3 text-right">Verified Qty</th>
                          <th className="py-2 px-3 text-center">Serial OK</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {verifyItems.map((it, idx) => (
                          <tr key={it.id}>
                            <td className="py-2 px-3 font-medium">
                              {it.asset_name}
                              {it.serial_number && (
                                <span className="block text-[11px] font-mono text-slate-400">{it.serial_number}</span>
                              )}
                            </td>
                            <td className="py-2 px-3">
                              {it.movement_classification === 'non_returnable' ? 'Non-Returnable' : 'Returnable'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold">{it.quantity_outward}</td>
                            <td className="py-2 px-3 text-right">
                              <input
                                type="number"
                                min={0}
                                value={it.verified_qty}
                                onChange={(e) => {
                                  const val = Number(e.target.value) || 0;
                                  setVerifyItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, verified_qty: val } : row))
                                  );
                                }}
                                className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                              />
                            </td>
                            <td className="py-2 px-3 text-center">
                              <input
                                type="checkbox"
                                checked={it.serial_confirmed}
                                onChange={(e) => {
                                  const val = e.target.checked;
                                  setVerifyItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, serial_confirmed: val } : row))
                                  );
                                }}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {hasQtyMismatch && (
                  <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-red-700 font-medium">
                    Verified quantity does not match approved quantity. Gate exit is blocked until amended or corrected.
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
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
