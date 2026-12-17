import React, { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Eye, Plus, Printer, RotateCcw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { generateGatePassPDF } from '../lib/exportUtils';
import { formatDateDDMMYYYY, todayISTInputDate } from '../lib/format';
import type { AssetRecord, InwardPass, OutwardPass, OutwardPassItem } from '../types/ham';

interface TrackerRow {
  outward_pass_id: string;
  outward_pass_number: string;
  outward_date: string;
  expected_return_date: string | null;
  department_name: string;
  vendor_name: string;
  asset_names: string;
  total_outward: number;
  total_returned: number;
  pending_return: number;
  days_outstanding: number;
  status_color: 'green' | 'yellow' | 'red' | 'blue';
  status_label: string;
  responsible_person: string;
}

export function GatePassesView({ mode }: { mode: 'outward' | 'inward' | 'returns' }) {
  const { masters, hasPermission, notify } = useAuth();
  const [outwardPasses, setOutwardPasses] = useState<OutwardPass[]>([]);
  const [inwardPasses, setInwardPasses] = useState<InwardPass[]>([]);
  const [trackerRows, setTrackerRows] = useState<TrackerRow[]>([]);
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Modals
  const [showOutwardModal, setShowOutwardModal] = useState(false);
  const [showInwardModal, setShowInwardModal] = useState(false);
  const [submittingOutward, setSubmittingOutward] = useState(false);
  const [submittingInward, setSubmittingInward] = useState(false);
  const [outwardDetail, setOutwardDetail] = useState<{
    pass: OutwardPass;
    items: OutwardPassItem[];
    approvals: Array<{ step_sequence: number; approver_role_name: string; decision: string; approver_name: string | null; remarks: string | null }>;
    linkedInwards: Array<{ id: string; pass_number: string; inward_date: string; inward_type_name: string; total_accepted: number; received_by_name: string }>;
  } | null>(null);

  // Outward Form
  const [outForm, setOutForm] = useState({
    outward_date: todayISTInputDate(),
    requesting_department_id: '',
    vendor_id: '',
    destination_name: '',
    destination_address: '',
    contact_person: '',
    mobile_number: '',
    purpose_id: '',
    expected_return_date: '',
    vehicle_number: '',
    challan_number: '',
    remarks: '',
    items: [{ asset_id: '', asset_name: '', asset_code: '', serial_number: '', quantity_outward: 1, condition_before_outward: 'Good', remarks: '' }],
  });

  // Inward Form (supports Partial Return against Reference Outward Pass)
  const [inForm, setInForm] = useState({
    inward_date: todayISTInputDate(),
    inward_type_id: '',
    vendor_id: '',
    contact_details: '',
    challan_number: '',
    invoice_number: '',
    reference_outward_pass_id: '',
    receiving_department_id: '',
    receiving_location_id: '',
    vehicle_number: '',
    driver_name: '',
    remarks: '',
    items: [
      {
        outward_item_id: '',
        asset_id: '',
        asset_name: '',
        serial_number: '',
        pending_max: 0,
        quantity_received: 1,
        quantity_accepted: 1,
        quantity_rejected: 0,
        condition_on_return: 'Good',
        remarks: '',
      },
    ],
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [oRes, iRes, tRes, aRes] = await Promise.all([
        apiRequest<{ passes: OutwardPass[] }>('/api/gate-passes/outward'),
        apiRequest<{ passes: InwardPass[] }>('/api/gate-passes/inward'),
        apiRequest<{ tracker: TrackerRow[] }>('/api/gate-passes/returns/tracker'),
        apiRequest<{ assets: AssetRecord[] }>('/api/assets'),
      ]);
      setOutwardPasses(oRes.passes);
      setInwardPasses(iRes.passes);
      setTrackerRows(tRes.tracker);
      setAssets(aRes.assets);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load gate passes');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [mode]);

  function openNewOutward() {
    setOutForm({
      outward_date: todayISTInputDate(),
      requesting_department_id: masters.departments?.[0]?.id || '',
      vendor_id: '',
      destination_name: '',
      destination_address: '',
      contact_person: '',
      mobile_number: '',
      purpose_id: masters.outward_purposes?.[0]?.id || '',
      expected_return_date: '',
      vehicle_number: '',
      challan_number: '',
      remarks: '',
      items: [{ asset_id: '', asset_name: '', asset_code: '', serial_number: '', quantity_outward: 1, condition_before_outward: 'Good', remarks: '' }],
    });
    setShowOutwardModal(true);
  }

  async function openNewInward(refOutwardPassId = '') {
    const base = {
      inward_date: todayISTInputDate(),
      inward_type_id:
        (refOutwardPassId
          ? masters.inward_types?.find((t) => t.code === 'REP_RET')?.id
          : masters.inward_types?.[0]?.id) ||
        masters.inward_types?.[0]?.id ||
        '',
      vendor_id: '',
      contact_details: '',
      challan_number: '',
      invoice_number: '',
      reference_outward_pass_id: refOutwardPassId,
      receiving_department_id: masters.departments?.[0]?.id || '',
      receiving_location_id: masters.locations?.[0]?.id || '',
      vehicle_number: '',
      driver_name: '',
      remarks: '',
      items: [
        {
          outward_item_id: '',
          asset_id: '',
          asset_name: '',
          serial_number: '',
          pending_max: 0,
          quantity_received: 1,
          quantity_accepted: 1,
          quantity_rejected: 0,
          condition_on_return: 'Good',
          remarks: '',
        },
      ],
    };

    if (refOutwardPassId) {
      try {
        const detail = await apiRequest<{ pass: OutwardPass; items: OutwardPassItem[] }>(
          `/api/gate-passes/outward/${refOutwardPassId}`
        );
        const pendingItems = detail.items.filter((it) => Number(it.quantity_pending) > 0);
        base.vendor_id = detail.pass.vendor_id || '';
        base.receiving_department_id = detail.pass.requesting_department_id;
        base.contact_details = `${detail.pass.contact_person || ''} ${detail.pass.mobile_number || ''}`.trim();
        base.items =
          pendingItems.length > 0
            ? pendingItems.map((it) => ({
                outward_item_id: it.id,
                asset_id: it.asset_id || '',
                asset_name: it.asset_name,
                serial_number: it.serial_number || '',
                pending_max: Number(it.quantity_pending),
                quantity_received: Number(it.quantity_pending),
                quantity_accepted: Number(it.quantity_pending),
                quantity_rejected: 0,
                condition_on_return: 'Good',
                remarks: '',
              }))
            : base.items;
      } catch (err) {
        notify('error', err instanceof Error ? err.message : 'Failed to load outward gate pass details');
      }
    }

    setInForm(base);
    setShowInwardModal(true);
  }

  async function handleSelectRefOutward(outId: string) {
    if (!outId) {
      setInForm((prev) => ({
        ...prev,
        reference_outward_pass_id: '',
        items: [
          {
            outward_item_id: '',
            asset_id: '',
            asset_name: '',
            serial_number: '',
            pending_max: 0,
            quantity_received: 1,
            quantity_accepted: 1,
            quantity_rejected: 0,
            condition_on_return: 'Good',
            remarks: '',
          },
        ],
      }));
      return;
    }
    try {
      const detail = await apiRequest<{ pass: OutwardPass; items: OutwardPassItem[] }>(
        `/api/gate-passes/outward/${outId}`
      );
      const pendingItems = detail.items.filter((it) => Number(it.quantity_pending) > 0);
      setInForm((prev) => ({
        ...prev,
        reference_outward_pass_id: outId,
        vendor_id: detail.pass.vendor_id || prev.vendor_id,
        receiving_department_id: detail.pass.requesting_department_id || prev.receiving_department_id,
        contact_details: `${detail.pass.contact_person || ''} ${detail.pass.mobile_number || ''}`.trim() || prev.contact_details,
        items:
          pendingItems.length > 0
            ? pendingItems.map((it) => ({
                outward_item_id: it.id,
                asset_id: it.asset_id || '',
                asset_name: it.asset_name,
                serial_number: it.serial_number || '',
                pending_max: Number(it.quantity_pending),
                quantity_received: Number(it.quantity_pending),
                quantity_accepted: Number(it.quantity_pending),
                quantity_rejected: 0,
                condition_on_return: 'Good',
                remarks: '',
              }))
            : prev.items,
      }));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load outward gate pass details');
    }
  }

  async function handleCreateOutward(e: React.FormEvent) {
    e.preventDefault();
    if (submittingOutward) return;
    setSubmittingOutward(true);
    try {
      const res = await apiRequest<{ pass_number: string }>('/api/gate-passes/outward', {
        method: 'POST',
        body: JSON.stringify(outForm),
      });
      notify('success', `Outward Gate Pass ${res.pass_number} submitted for approval.`);
      setShowOutwardModal(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create outward pass');
    } finally {
      setSubmittingOutward(false);
    }
  }

  async function handleCreateInward(e: React.FormEvent) {
    e.preventDefault();
    if (submittingInward) return;

    for (const item of inForm.items) {
      if (item.quantity_received <= 0) {
        notify('error', `Received quantity must be at least 1 for '${item.asset_name}'.`);
        return;
      }
      if (item.quantity_accepted + item.quantity_rejected > item.quantity_received) {
        notify(
          'error',
          `Accepted (${item.quantity_accepted}) + Rejected (${item.quantity_rejected}) cannot exceed Received (${item.quantity_received}) for '${item.asset_name}'.`
        );
        return;
      }
      if (item.pending_max > 0 && item.quantity_accepted > item.pending_max) {
        notify(
          'error',
          `Accepted quantity (${item.quantity_accepted}) exceeds pending return balance (${item.pending_max}) for '${item.asset_name}'.`
        );
        return;
      }
    }

    setSubmittingInward(true);
    try {
      const res = await apiRequest<{ pass_number: string }>('/api/gate-passes/inward', {
        method: 'POST',
        body: JSON.stringify(inForm),
      });
      notify('success', `Inward Gate Pass ${res.pass_number} recorded and reconciled.`);
      setShowInwardModal(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create inward pass');
    } finally {
      setSubmittingInward(false);
    }
  }

  async function viewOutwardDetail(id: string) {
    const res = await apiRequest<typeof outwardDetail>(`/api/gate-passes/outward/${id}`);
    setOutwardDetail(res);
  }

  async function printOutwardPdf(id: string) {
    const res = await apiRequest<{ pass: OutwardPass; items: OutwardPassItem[] }>(`/api/gate-passes/outward/${id}`);
    await generateGatePassPDF({
      type: 'OUTWARD',
      passNumber: res.pass.pass_number,
      date: res.pass.outward_date,
      department: res.pass.department_name || '—',
      counterparty: res.pass.vendor_name || res.pass.destination_name,
      purposeOrType: res.pass.purpose_name || '—',
      challan: res.pass.challan_number,
      vehicle: res.pass.vehicle_number,
      driver: res.pass.driver_name,
      status: res.pass.approval_status,
      authorizedBy: (res.pass as unknown as { approved_by_name?: string }).approved_by_name,
      verifiedBy: res.pass.security_verified_by_name,
      remarks: res.pass.remarks,
      items: res.items.map((it) => ({
        name: it.asset_name,
        serial: it.serial_number,
        qty1: it.quantity_outward,
        qty2: it.quantity_returned,
        condition: it.condition_before_outward,
      })),
    });
  }

  async function printInwardPdf(id: string) {
    const res = await apiRequest<{
      pass: InwardPass;
      items: Array<{ asset_name: string; serial_number: string | null; quantity_received: number; quantity_accepted: number; condition_on_return: string }>;
    }>(`/api/gate-passes/inward/${id}`);
    await generateGatePassPDF({
      type: 'INWARD',
      passNumber: res.pass.pass_number,
      date: res.pass.inward_date,
      department: res.pass.department_name || '—',
      counterparty: res.pass.vendor_name || 'Direct Receipt',
      purposeOrType: res.pass.inward_type_name || '—',
      challan: res.pass.challan_number,
      vehicle: res.pass.vehicle_number,
      driver: res.pass.driver_name,
      status: res.pass.approval_status,
      authorizedBy: res.pass.received_by_name,
      verifiedBy: (res.pass as unknown as { security_verified_by_name?: string }).security_verified_by_name,
      remarks: res.pass.remarks,
      items: res.items.map((it) => ({
        name: it.asset_name,
        serial: it.serial_number,
        qty1: it.quantity_received,
        qty2: it.quantity_accepted,
        condition: it.condition_on_return,
      })),
    });
  }

  const dispatchedWithPending = outwardPasses.filter(
    (p) => p.approval_status === 'Approved & Dispatched' && Number(p.total_pending) > 0
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">
            {mode === 'outward'
              ? 'Outward Gate Pass Management'
              : mode === 'inward'
                ? 'Inward Gate Pass Management'
                : 'Asset Return Tracker & Partial Reconciliation'}
          </h2>
          <p className="text-xs text-slate-500">
            {mode === 'returns'
              ? 'Pending Quantity = Approved & Verified Outward Quantity − Accepted Returned Quantity'
              : 'Numbered institutional gate passes with PDF generation, approval gating, and return linkage'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {hasPermission('outward', 'create') && (mode === 'outward' || mode === 'returns') && (
            <button
              onClick={openNewOutward}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0F2342] hover:bg-[#19345E] rounded-lg inline-flex items-center gap-1.5"
            >
              <ArrowUpRight className="w-3.5 h-3.5" /> New Outward Gate Pass
            </button>
          )}
          {hasPermission('inward', 'create') && (mode === 'inward' || mode === 'returns') && (
            <button
              onClick={() => openNewInward()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
            >
              <ArrowDownLeft className="w-3.5 h-3.5" /> Record Inward / Partial Return
            </button>
          )}
        </div>
      </div>

      {/* MODE 1: OUTWARD GATE PASSES */}
      {mode === 'outward' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Pass / Request No</th>
                <th className="py-2.5 px-4">Outward Date</th>
                <th className="py-2.5 px-4">Department</th>
                <th className="py-2.5 px-4">Vendor / Destination</th>
                <th className="py-2.5 px-4">Purpose</th>
                <th className="py-2.5 px-4 text-right">Outward / Ret / Pend</th>
                <th className="py-2.5 px-4">Approval Status</th>
                <th className="py-2.5 px-4">Return Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    Loading outward passes...
                  </td>
                </tr>
              ) : (
                outwardPasses.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono">
                      <div className="font-semibold text-[#0F2342]">{p.pass_number}</div>
                      <div className="text-[11px] text-slate-400">{p.request_number}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">
                      <div>{formatDateDDMMYYYY(p.outward_date)}</div>
                      <div className="text-[11px] text-slate-400">
                        Due: {formatDateDDMMYYYY(p.expected_return_date)}
                      </div>
                    </td>
                    <td className="py-2.5 px-4">{p.department_name}</td>
                    <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                    <td className="py-2.5 px-4">{p.purpose_name}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      <strong>{p.total_outward}</strong> / {p.total_returned} /{' '}
                      <span className={Number(p.total_pending) > 0 ? 'text-[#D97706] font-bold' : 'text-[#16A34A]'}>
                        {p.total_pending}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-700">{p.approval_status}</td>
                    <td className="py-2.5 px-4 font-semibold">
                      <span
                        className={
                          p.computed_status === 'Fully Returned'
                            ? 'text-[#16A34A]'
                            : p.computed_status === 'Overdue'
                              ? 'text-[#DC2626]'
                              : p.computed_status === 'Approval Pending'
                                ? 'text-[#2563EB]'
                                : 'text-[#D97706]'
                        }
                      >
                        {p.computed_status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        onClick={() => viewOutwardDetail(p.id)}
                        className="p-1.5 text-slate-500 hover:text-[#0D9488]"
                        title="View Pass & Reconciliation"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => printOutwardPdf(p.id)}
                        className="p-1.5 text-slate-500 hover:text-[#0F2342]"
                        title="Print Gate Pass PDF"
                      >
                        <Printer className="w-4 h-4" />
                      </button>
                      {p.approval_status === 'Approved & Dispatched' &&
                        Number(p.total_pending) > 0 &&
                        hasPermission('inward', 'create') && (
                          <button
                            onClick={() => openNewInward(p.id)}
                            className="ml-1 px-2 py-1 text-[11px] font-semibold bg-[#0D9488] text-white rounded"
                          >
                            Receive Lot
                          </button>
                        )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* MODE 2: INWARD GATE PASSES */}
      {mode === 'inward' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Inward Pass No</th>
                <th className="py-2.5 px-4">Date · Time</th>
                <th className="py-2.5 px-4">Inward Type</th>
                <th className="py-2.5 px-4">Ref Outward Pass</th>
                <th className="py-2.5 px-4">Vendor</th>
                <th className="py-2.5 px-4">Receiving Dept</th>
                <th className="py-2.5 px-4 text-right">Recd / Acc / Rej</th>
                <th className="py-2.5 px-4">Received By</th>
                <th className="py-2.5 px-4 text-right">PDF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inwardPasses.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">{p.pass_number}</td>
                  <td className="py-2.5 px-4 font-mono tabular-nums">
                    {formatDateDDMMYYYY(p.inward_date)} · {p.inward_time}
                  </td>
                  <td className="py-2.5 px-4">{p.inward_type_name}</td>
                  <td className="py-2.5 px-4 font-mono text-[#0D9488]">
                    {p.reference_outward_pass_number || 'Standalone'}
                  </td>
                  <td className="py-2.5 px-4">{p.vendor_name || '—'}</td>
                  <td className="py-2.5 px-4">{p.department_name}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    {p.total_received} / <strong className="text-[#16A34A]">{p.total_accepted}</strong> /{' '}
                    <span className="text-[#DC2626]">{p.total_rejected}</span>
                  </td>
                  <td className="py-2.5 px-4">{p.received_by_name}</td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      onClick={() => printInwardPdf(p.id)}
                      className="p-1.5 text-slate-500 hover:text-[#0F2342]"
                      title="Download Inward PDF"
                    >
                      <Printer className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* MODE 3: PARTIAL ASSET RETURN TRACKER (§9) */}
      {mode === 'returns' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="font-semibold text-[#16A34A]">● Green: Fully Returned</span>
              <span className="font-semibold text-[#D97706]">● Yellow: Partially Returned / Pending</span>
              <span className="font-semibold text-[#DC2626]">● Red: Overdue</span>
              <span className="font-semibold text-[#2563EB]">● Blue: Approval Pending</span>
            </div>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Outward Pass No</th>
                <th className="py-2.5 px-4">Outward Date</th>
                <th className="py-2.5 px-4">Department</th>
                <th className="py-2.5 px-4">Vendor</th>
                <th className="py-2.5 px-4">Asset Name</th>
                <th className="py-2.5 px-4 text-right">Total Outward</th>
                <th className="py-2.5 px-4 text-right">Total Returned</th>
                <th className="py-2.5 px-4 text-right">Pending Return</th>
                <th className="py-2.5 px-4">Expected Return</th>
                <th className="py-2.5 px-4 text-right">Days Out</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Responsible</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {trackerRows.map((row) => {
                const statusClass =
                  row.status_color === 'green'
                    ? 'text-[#16A34A]'
                    : row.status_color === 'red'
                      ? 'text-[#DC2626]'
                      : row.status_color === 'blue'
                        ? 'text-[#2563EB]'
                        : 'text-[#D97706]';

                return (
                  <tr key={row.outward_pass_id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-semibold text-[#0F2342]">
                      <button onClick={() => viewOutwardDetail(row.outward_pass_id)} className="hover:underline">
                        {row.outward_pass_number}
                      </button>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateDDMMYYYY(row.outward_date)}</td>
                    <td className="py-2.5 px-4">{row.department_name}</td>
                    <td className="py-2.5 px-4">{row.vendor_name}</td>
                    <td className="py-2.5 px-4 max-w-[200px] truncate">{row.asset_names}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                      {row.total_outward}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#16A34A] font-semibold">
                      {row.total_returned}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-[#0F2342]">
                      {row.pending_return}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">
                      {formatDateDDMMYYYY(row.expected_return_date)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {row.days_outstanding}
                    </td>
                    <td className={`py-2.5 px-4 font-bold ${statusClass}`}>{row.status_label}</td>
                    <td className="py-2.5 px-4">{row.responsible_person}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {row.status_color !== 'blue' &&
                        row.pending_return > 0 &&
                        hasPermission('inward', 'create') && (
                          <button
                            onClick={() => openNewInward(row.outward_pass_id)}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-[#0D9488] hover:bg-[#0F766E] text-white rounded inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" /> Receive Return
                          </button>
                        )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* NEW OUTWARD GATE PASS MODAL */}
      {showOutwardModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#0F2342]">Create Outward Gate Pass Request</h3>
              <button onClick={() => setShowOutwardModal(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateOutward} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Outward Date *</label>
                  <input
                    type="date"
                    required
                    value={outForm.outward_date}
                    onChange={(e) => setOutForm({ ...outForm, outward_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Requesting Department *</label>
                  <select
                    required
                    value={outForm.requesting_department_id}
                    onChange={(e) => setOutForm({ ...outForm, requesting_department_id: e.target.value })}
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
                  <label className="block font-semibold text-slate-700 mb-1">Outward Purpose *</label>
                  <select
                    required
                    value={outForm.purpose_id}
                    onChange={(e) => setOutForm({ ...outForm, purpose_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.outward_purposes || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Vendor</label>
                  <select
                    value={outForm.vendor_id}
                    onChange={(e) => {
                      const v = (masters.vendors || []).find((x) => x.id === e.target.value);
                      setOutForm({
                        ...outForm,
                        vendor_id: e.target.value,
                        destination_name: v?.name ? String(v.name) : outForm.destination_name,
                        contact_person: v?.contact_person ? String(v.contact_person) : outForm.contact_person,
                        mobile_number: v?.mobile_number ? String(v.mobile_number) : outForm.mobile_number,
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Registered Vendor (Optional)</option>
                    {(masters.vendors || []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Destination Name *</label>
                  <input
                    required
                    value={outForm.destination_name}
                    onChange={(e) => setOutForm({ ...outForm, destination_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expected Return Date</label>
                  <input
                    type="date"
                    value={outForm.expected_return_date}
                    onChange={(e) => setOutForm({ ...outForm, expected_return_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Contact Person</label>
                  <input
                    value={outForm.contact_person}
                    onChange={(e) => setOutForm({ ...outForm, contact_person: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Challan Number</label>
                  <input
                    value={outForm.challan_number}
                    onChange={(e) => setOutForm({ ...outForm, challan_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
                  <input
                    value={outForm.remarks}
                    onChange={(e) => setOutForm({ ...outForm, remarks: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* Line Items */}
              <div className="border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-bold text-[#0F2342]">Assets / Items to Dispatch</h4>
                  <button
                    type="button"
                    onClick={() =>
                      setOutForm({
                        ...outForm,
                        items: [
                          ...outForm.items,
                          { asset_id: '', asset_name: '', asset_code: '', serial_number: '', quantity_outward: 1, condition_before_outward: 'Good', remarks: '' },
                        ],
                      })
                    }
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add Item
                  </button>
                </div>

                <div className="space-y-2">
                  {outForm.items.map((item, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2 rounded border border-slate-200">
                      <select
                        value={item.asset_id}
                        onChange={(e) => {
                          const found = assets.find((a) => a.id === e.target.value);
                          const next = [...outForm.items];
                          next[idx] = {
                            ...next[idx],
                            asset_id: e.target.value,
                            asset_name: found ? found.asset_name : next[idx].asset_name,
                            asset_code: found ? found.asset_code : '',
                            serial_number: found?.serial_number || '',
                          };
                          setOutForm({ ...outForm, items: next });
                        }}
                        className="col-span-4 px-2 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select Registered Asset (or type below)</option>
                        {assets.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.asset_code} — {a.asset_name}
                          </option>
                        ))}
                      </select>
                      <input
                        required
                        placeholder="Asset Name *"
                        value={item.asset_name}
                        onChange={(e) => {
                          const next = [...outForm.items];
                          next[idx].asset_name = e.target.value;
                          setOutForm({ ...outForm, items: next });
                        }}
                        className="col-span-3 px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                      <input
                        placeholder="Serial No"
                        value={item.serial_number}
                        onChange={(e) => {
                          const next = [...outForm.items];
                          next[idx].serial_number = e.target.value;
                          setOutForm({ ...outForm, items: next });
                        }}
                        className="col-span-2 px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                      <input
                        type="number"
                        min={1}
                        required
                        value={item.quantity_outward}
                        onChange={(e) => {
                          const next = [...outForm.items];
                          next[idx].quantity_outward = Number(e.target.value);
                          setOutForm({ ...outForm, items: next });
                        }}
                        className="col-span-2 px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                      {outForm.items.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setOutForm({ ...outForm, items: outForm.items.filter((_, i) => i !== idx) })
                          }
                          className="col-span-1 text-red-600 font-bold"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowOutwardModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingOutward}
                  className="px-5 py-2 bg-[#0F2342] text-white font-semibold rounded-lg disabled:opacity-60"
                >
                  {submittingOutward ? 'Submitting...' : 'Submit Outward Gate Pass'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* NEW INWARD / PARTIAL RETURN MODAL */}
      {showInwardModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#0F2342]">Record Inward Gate Pass &amp; Return Reconciliation</h3>
              <button onClick={() => setShowInwardModal(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateInward} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Inward Date *</label>
                  <input
                    type="date"
                    required
                    value={inForm.inward_date}
                    onChange={(e) => setInForm({ ...inForm, inward_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Inward Type *</label>
                  <select
                    required
                    value={inForm.inward_type_id}
                    onChange={(e) => setInForm({ ...inForm, inward_type_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.inward_types || []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Link Outward Pass (Partial Return)</label>
                  <select
                    value={inForm.reference_outward_pass_id}
                    onChange={(e) => handleSelectRefOutward(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Standalone Inward (No Outward Ref)</option>
                    {dispatchedWithPending.map((op) => (
                      <option key={op.id} value={op.id}>
                        {op.pass_number} — Pending {op.total_pending} ({op.vendor_name || op.destination_name})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Receiving Department *</label>
                  <select
                    required
                    value={inForm.receiving_department_id}
                    onChange={(e) => setInForm({ ...inForm, receiving_department_id: e.target.value })}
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
                  <label className="block font-semibold text-slate-700 mb-1">Vendor</label>
                  <select
                    value={inForm.vendor_id}
                    onChange={(e) => setInForm({ ...inForm, vendor_id: e.target.value })}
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
                  <label className="block font-semibold text-slate-700 mb-1">Challan / Invoice No</label>
                  <input
                    value={inForm.challan_number}
                    onChange={(e) => setInForm({ ...inForm, challan_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Vehicle Number</label>
                  <input
                    value={inForm.vehicle_number}
                    onChange={(e) => setInForm({ ...inForm, vehicle_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Driver Name</label>
                  <input
                    value={inForm.driver_name}
                    onChange={(e) => setInForm({ ...inForm, driver_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
                  <input
                    value={inForm.remarks}
                    onChange={(e) => setInForm({ ...inForm, remarks: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-bold text-[#0F2342]">Received Quantities &amp; Reconciliation</h4>
                  <span className="text-[11px] text-slate-500">
                    Accepted + Rejected cannot exceed Received. Rejected units stay pending on the outward pass.
                  </span>
                </div>
                {inForm.items.map((item, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-end bg-slate-50 p-2.5 rounded border border-slate-200">
                    <div className="col-span-4">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Asset Name</label>
                      <input
                        required
                        value={item.asset_name}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => (i === idx ? { ...it, asset_name: val } : it)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Serial / Range</label>
                      <input
                        value={item.serial_number}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => (i === idx ? { ...it, serial_number: val } : it)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">
                        Received {item.pending_max > 0 ? `(Bal: ${item.pending_max})` : ''}
                      </label>
                      <input
                        type="number"
                        min={1}
                        required
                        value={item.quantity_received}
                        onFocus={(e) => e.target.select()}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => {
                          const received = Math.max(0, Number(e.target.value) || 0);
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => {
                              if (i !== idx) return it;
                              const rejected = Math.min(it.quantity_rejected, received);
                              const rawAccepted = Math.max(0, received - rejected);
                              const accepted =
                                it.pending_max > 0 ? Math.min(rawAccepted, it.pending_max) : rawAccepted;
                              return {
                                ...it,
                                quantity_received: received,
                                quantity_accepted: accepted,
                                quantity_rejected: Math.min(rejected, Math.max(0, received - accepted)),
                              };
                            }),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Accepted Qty</label>
                      <input
                        type="number"
                        min={0}
                        max={item.pending_max > 0 ? Math.min(item.quantity_received, item.pending_max) : item.quantity_received}
                        required
                        value={item.quantity_accepted}
                        onFocus={(e) => e.target.select()}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => {
                          const raw = Math.max(0, Number(e.target.value) || 0);
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => {
                              if (i !== idx) return it;
                              const maxAcc =
                                it.pending_max > 0
                                  ? Math.min(it.quantity_received, it.pending_max)
                                  : it.quantity_received;
                              const accepted = Math.min(raw, maxAcc);
                              const rejected =
                                accepted + it.quantity_rejected > it.quantity_received
                                  ? Math.max(0, it.quantity_received - accepted)
                                  : it.quantity_rejected;
                              return { ...it, quantity_accepted: accepted, quantity_rejected: rejected };
                            }),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Rejected Qty</label>
                      <input
                        type="number"
                        min={0}
                        max={item.quantity_received}
                        value={item.quantity_rejected}
                        onFocus={(e) => e.target.select()}
                        onWheel={(e) => e.currentTarget.blur()}
                        onChange={(e) => {
                          const raw = Math.max(0, Number(e.target.value) || 0);
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => {
                              if (i !== idx) return it;
                              const rejected = Math.min(raw, it.quantity_received);
                              const accepted =
                                it.quantity_accepted + rejected > it.quantity_received
                                  ? Math.max(0, it.quantity_received - rejected)
                                  : it.quantity_accepted;
                              return { ...it, quantity_accepted: accepted, quantity_rejected: rejected };
                            }),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowInwardModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingInward}
                  className="px-5 py-2 bg-[#0D9488] text-white font-semibold rounded-lg disabled:opacity-60"
                >
                  {submittingInward ? 'Saving...' : 'Confirm Inward & Reconcile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* OUTWARD DETAIL & LINKED PARTIAL RETURNS MODAL */}
      {outwardDetail && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto space-y-5 text-xs">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <p className="font-mono text-[#0D9488] font-semibold">{outwardDetail.pass.pass_number}</p>
                <h3 className="text-lg font-bold text-[#0F2342]">
                  {outwardDetail.pass.vendor_name || outwardDetail.pass.destination_name}
                </h3>
              </div>
              <button onClick={() => setOutwardDetail(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <span className="text-slate-400 block">Department</span>
                <strong>{outwardDetail.pass.department_name}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">Outward Date</span>
                <strong className="font-mono">{formatDateDDMMYYYY(outwardDetail.pass.outward_date)}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">Expected Return</span>
                <strong className="font-mono">{formatDateDDMMYYYY(outwardDetail.pass.expected_return_date)}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">Approval Status</span>
                <strong>{outwardDetail.pass.approval_status}</strong>
              </div>
            </div>

            <div>
              <h4 className="font-bold text-[#0F2342] mb-2">Line Item Return Reconciliation</h4>
              <table className="w-full text-left border border-slate-200 rounded">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Asset</th>
                    <th className="py-2 px-3 text-right">Outward</th>
                    <th className="py-2 px-3 text-right">Returned</th>
                    <th className="py-2 px-3 text-right">Pending</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {outwardDetail.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 px-3 font-medium">{it.asset_name}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{it.quantity_outward}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#16A34A]">
                        {it.quantity_returned}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#D97706]">
                        {it.quantity_pending}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <h4 className="font-bold text-[#0F2342] mb-2">
                Linked Inward Return Lots ({outwardDetail.linkedInwards.length})
              </h4>
              {outwardDetail.linkedInwards.length === 0 ? (
                <p className="text-slate-400">No inward returns recorded against this outward pass yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {outwardDetail.linkedInwards.map((inw) => (
                    <div
                      key={inw.id}
                      className="flex items-center justify-between px-3 py-2 bg-slate-50 border border-slate-200 rounded"
                    >
                      <span>
                        <strong className="font-mono">{inw.pass_number}</strong> · {inw.inward_type_name} ·{' '}
                        {inw.received_by_name}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-[#16A34A]">
                        {formatDateDDMMYYYY(inw.inward_date)} · Accepted {inw.total_accepted}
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
  );
}
