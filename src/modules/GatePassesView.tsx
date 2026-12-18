import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Paperclip,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest, getAuthToken } from '../lib/api';
import { generateGatePassPDF } from '../lib/exportUtils';
import { formatDateDDMMYYYY, formatINR, todayISTInputDate } from '../lib/format';
import type {
  AssetRecord,
  InwardPass,
  MovementClassification,
  OutwardPass,
  OutwardPassItem,
} from '../types/ham';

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

interface OutwardItemDraft {
  movement_classification: MovementClassification;
  asset_id: string;
  asset_category_id: string;
  asset_code: string;
  asset_name: string;
  serial_number: string;
  quantity_outward: number;
  unit: string;
  condition_before_outward: string;
  vendor_id: string;
  destination_name: string;
  purpose_id: string;
  purpose_name: string;
  expected_return_date: string;
  expected_return_quantity: number;
  expected_return_remarks: string;
  non_returnable_purpose: string;
  non_returnable_reason: string;
  estimated_value: string;
  book_value: string;
  remarks: string;
}

interface UploadedAttachment {
  id: string;
  file_name: string;
  storage_path: string;
  mime_type?: string;
}

const RETURNABLE_PURPOSES = [
  'Repair',
  'AMC',
  'Calibration',
  'Warranty',
  'Inspection',
  'External Testing',
  'Temporary Loan',
  'Demonstration',
  'Other',
];

const NON_RETURNABLE_PURPOSES = [
  'Consumable Supply',
  'Permanent Transfer',
  'Donation',
  'Sale',
  'Scrap',
  'Disposal',
  'Write-off',
  'Replacement Exchange',
  'Permanent External Movement',
  'Other',
];

function makeBlankOutwardItem(
  classification: MovementClassification,
  defaults?: { vendor_id?: string; destination_name?: string; expected_return_date?: string }
): OutwardItemDraft {
  return {
    movement_classification: classification,
    asset_id: '',
    asset_category_id: '',
    asset_code: '',
    asset_name: '',
    serial_number: '',
    quantity_outward: 1,
    unit: 'Nos',
    condition_before_outward: 'Good',
    vendor_id: defaults?.vendor_id || '',
    destination_name: defaults?.destination_name || '',
    purpose_id: '',
    purpose_name: classification === 'returnable' ? 'Repair' : 'Consumable Supply',
    expected_return_date: classification === 'returnable' ? defaults?.expected_return_date || '' : '',
    expected_return_quantity: classification === 'returnable' ? 1 : 0,
    expected_return_remarks: '',
    non_returnable_purpose: classification === 'non_returnable' ? 'Consumable Supply' : '',
    non_returnable_reason: '',
    estimated_value: '',
    book_value: '',
    remarks: '',
  };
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
  const [isReviewingDraft, setIsReviewingDraft] = useState(false);
  const [showInwardModal, setShowInwardModal] = useState(false);
  const [submittingOutward, setSubmittingOutward] = useState(false);
  const [submittingInward, setSubmittingInward] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);

  const [outwardDetail, setOutwardDetail] = useState<{
    pass: OutwardPass;
    items: OutwardPassItem[];
    approvals: Array<{
      step_sequence: number;
      approver_role_name: string;
      decision: string;
      approver_name: string | null;
      remarks: string | null;
    }>;
    linkedInwards: Array<{
      id: string;
      pass_number: string;
      inward_date: string;
      inward_type_name: string;
      total_accepted: number;
      received_by_name: string;
    }>;
    attachments?: Array<{ id: string; file_name: string; document_type?: string; file_size?: number }>;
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
    items: [makeBlankOutwardItem('returnable')] as OutwardItemDraft[],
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
    submit_for_approval: false,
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

  const [mixedInfoNotice, setMixedInfoNotice] = useState<string | null>(null);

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
    const defaultPurposeId = masters.outward_purposes?.[0]?.id || '';
    setOutForm({
      outward_date: todayISTInputDate(),
      requesting_department_id: masters.departments?.[0]?.id || '',
      vendor_id: '',
      destination_name: '',
      destination_address: '',
      contact_person: '',
      mobile_number: '',
      purpose_id: defaultPurposeId,
      expected_return_date: '',
      vehicle_number: '',
      challan_number: '',
      remarks: '',
      items: [makeBlankOutwardItem('returnable')],
    });
    setAttachments([]);
    setIsReviewingDraft(false);
    setShowOutwardModal(true);
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      notify('error', 'Supporting document must be under 5 MB.');
      return;
    }
    setUploadingDoc(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });

      const uploaded = await apiRequest<UploadedAttachment>('/api/assets/documents/upload', {
        method: 'POST',
        body: JSON.stringify({
          bucket: 'outward-documents',
          file_name: file.name,
          mime_type: file.type || 'application/octet-stream',
          base64_data: base64Data,
          asset_id: null,
          document_type: 'Outward Gate Pass Supporting Doc',
          related_module: 'outward_gate_passes',
          related_id: null,
        }),
      });
      setAttachments((prev) => [...prev, { ...uploaded, mime_type: file.type }]);
      notify('success', `Uploaded ${uploaded.file_name}`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Document upload failed');
    } finally {
      setUploadingDoc(false);
      e.target.value = '';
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
      notify('error', err instanceof Error ? err.message : 'Failed to download document');
    }
  }

  // Dynamic transaction summary counts
  const draftSummary = useMemo(() => {
    const returnableItems = outForm.items.filter((i) => i.movement_classification === 'returnable');
    const nonReturnableItems = outForm.items.filter((i) => i.movement_classification === 'non_returnable');
    const totalReturnableQty = returnableItems.reduce((s, i) => s + Math.max(0, Number(i.quantity_outward || 0)), 0);
    const totalNonReturnableQty = nonReturnableItems.reduce(
      (s, i) => s + Math.max(0, Number(i.quantity_outward || 0)),
      0
    );
    const totalExpectedReturnQty = returnableItems.reduce(
      (s, i) => s + Math.max(0, Number(i.expected_return_quantity || i.quantity_outward || 0)),
      0
    );
    const hasDisposalAsset = nonReturnableItems.some(
      (i) =>
        Boolean(i.asset_id) &&
        ['Disposal', 'Scrap', 'Write-off', 'Donation', 'Sale'].some((kw) =>
          (i.non_returnable_purpose || '').toLowerCase().includes(kw.toLowerCase())
        )
    );
    return {
      returnableCount: returnableItems.length,
      nonReturnableCount: nonReturnableItems.length,
      totalReturnableQty,
      totalNonReturnableQty,
      totalOutQty: totalReturnableQty + totalNonReturnableQty,
      totalExpectedReturnQty,
      hasDisposalAsset,
    };
  }, [outForm.items]);

  function validateOutwardDraft(): boolean {
    if (!outForm.destination_name.trim()) {
      notify('error', 'Default Destination / Vendor Name is required.');
      return false;
    }
    if (outForm.items.length === 0) {
      notify('error', 'Add at least one item to the outward gate pass.');
      return false;
    }
    const headerPurpose = (masters.outward_purposes || []).find((p) => p.id === outForm.purpose_id);
    const headerRequiresReturn = headerPurpose ? headerPurpose.requires_return !== 0 : true;

    for (let i = 0; i < outForm.items.length; i++) {
      const it = outForm.items[i];
      if (!it.asset_name.trim()) {
        notify('error', `Item #${i + 1}: Item Name is required.`);
        return false;
      }
      if (!it.quantity_outward || it.quantity_outward <= 0) {
        notify('error', `Item #${i + 1} (${it.asset_name}): Quantity must be at least 1.`);
        return false;
      }
      if (it.movement_classification === 'returnable') {
        const expDate = it.expected_return_date || outForm.expected_return_date;
        if (headerRequiresReturn && !expDate) {
          notify('error', `Returnable item '${it.asset_name}' requires an Expected Return Date.`);
          return false;
        }
      } else {
        if (!it.non_returnable_purpose.trim()) {
          notify('error', `Non-Returnable item '${it.asset_name}' requires a Purpose.`);
          return false;
        }
        if (!it.non_returnable_reason.trim()) {
          notify('error', `Non-Returnable item '${it.asset_name}' requires a Reason for permanent outward movement.`);
          return false;
        }
      }
    }
    return true;
  }

  function handleProceedToReview(e: React.FormEvent) {
    e.preventDefault();
    if (!validateOutwardDraft()) return;
    setIsReviewingDraft(true);
  }

  async function handleSubmitOutward() {
    if (submittingOutward || !validateOutwardDraft()) return;
    setSubmittingOutward(true);
    try {
      const payload = {
        outward_date: outForm.outward_date,
        requesting_department_id: outForm.requesting_department_id,
        vendor_id: outForm.vendor_id || null,
        destination_name: outForm.destination_name.trim(),
        destination_address: outForm.destination_address || null,
        contact_person: outForm.contact_person || null,
        mobile_number: outForm.mobile_number || null,
        purpose_id: outForm.purpose_id,
        expected_return_date: outForm.expected_return_date || null,
        vehicle_number: outForm.vehicle_number || null,
        challan_number: outForm.challan_number || null,
        remarks: outForm.remarks || null,
        attachment_ids: attachments.map((a) => a.id),
        items: outForm.items.map((it) => {
          const isRet = it.movement_classification === 'returnable';
          return {
            asset_id: it.asset_id || null,
            asset_category_id: it.asset_category_id || null,
            asset_code: it.asset_code || null,
            asset_name: it.asset_name.trim(),
            serial_number: it.serial_number?.trim() || null,
            quantity_outward: Number(it.quantity_outward),
            unit: it.unit || 'Nos',
            condition_before_outward: it.condition_before_outward || 'Good',
            movement_classification: it.movement_classification,
            vendor_id: it.vendor_id || outForm.vendor_id || null,
            destination_name: it.destination_name?.trim() || outForm.destination_name.trim(),
            purpose_name: isRet ? it.purpose_name : it.non_returnable_purpose,
            expected_return_date: isRet ? it.expected_return_date || outForm.expected_return_date || null : null,
            expected_return_quantity: isRet ? Number(it.expected_return_quantity || it.quantity_outward) : 0,
            expected_return_remarks: isRet ? it.expected_return_remarks || null : null,
            non_returnable_purpose: !isRet ? it.non_returnable_purpose : null,
            non_returnable_reason: !isRet ? it.non_returnable_reason.trim() : null,
            estimated_value: !isRet && it.estimated_value !== '' ? Number(it.estimated_value) : null,
            book_value: !isRet && it.book_value !== '' ? Number(it.book_value) : null,
            remarks: it.remarks || null,
          };
        }),
      };
      const res = await apiRequest<{ pass_number: string }>('/api/gate-passes/outward', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      notify('success', `Outward Gate Pass ${res.pass_number} submitted for approval.`);
      setShowOutwardModal(false);
      setIsReviewingDraft(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create outward pass');
    } finally {
      setSubmittingOutward(false);
    }
  }

  async function openNewInward(refOutwardPassId = '') {
    setMixedInfoNotice(null);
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
      submit_for_approval: false,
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
        const pendingItems = detail.items.filter(
          (it) => it.movement_classification !== 'non_returnable' && Number(it.quantity_pending) > 0
        );
        const skippedNonRetCount = detail.items.filter(
          (it) => it.movement_classification === 'non_returnable'
        ).length;
        if (skippedNonRetCount > 0) {
          setMixedInfoNotice(
            `${skippedNonRetCount} Non-Returnable item(s) in ${detail.pass.pass_number} were automatically excluded from return receipt.`
          );
        }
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
    setMixedInfoNotice(null);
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
      const pendingItems = detail.items.filter(
        (it) => it.movement_classification !== 'non_returnable' && Number(it.quantity_pending) > 0
      );
      const skippedNonRetCount = detail.items.filter(
        (it) => it.movement_classification === 'non_returnable'
      ).length;
      if (skippedNonRetCount > 0) {
        setMixedInfoNotice(
          `${skippedNonRetCount} Non-Returnable item(s) in ${detail.pass.pass_number} were automatically excluded from return receipt.`
        );
      }
      setInForm((prev) => ({
        ...prev,
        reference_outward_pass_id: outId,
        vendor_id: detail.pass.vendor_id || prev.vendor_id,
        receiving_department_id: detail.pass.requesting_department_id || prev.receiving_department_id,
        contact_details:
          `${detail.pass.contact_person || ''} ${detail.pass.mobile_number || ''}`.trim() || prev.contact_details,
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
      const res = await apiRequest<{ pass_number: string; approval_status?: string }>('/api/gate-passes/inward', {
        method: 'POST',
        body: JSON.stringify(inForm),
      });
      notify(
        'success',
        res.approval_status === 'Pending Approval'
          ? `Inward Gate Pass ${res.pass_number} submitted for Inward Approval.`
          : `Inward Gate Pass ${res.pass_number} recorded and reconciled.`
      );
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
        qty2: it.movement_classification === 'non_returnable' ? 0 : it.quantity_returned,
        condition: it.condition_before_outward,
        classification: it.movement_classification === 'non_returnable' ? 'Non-Returnable' : 'Returnable',
        expectedReturn:
          it.movement_classification === 'non_returnable'
            ? 'Not Applicable'
            : it.expected_return_date
              ? formatDateDDMMYYYY(it.expected_return_date)
              : res.pass.expected_return_date
                ? formatDateDDMMYYYY(res.pass.expected_return_date)
                : '—',
      })),
    });
  }

  async function printInwardPdf(id: string) {
    const res = await apiRequest<{
      pass: InwardPass;
      items: Array<{
        asset_name: string;
        serial_number: string | null;
        quantity_received: number;
        quantity_accepted: number;
        condition_on_return: string;
      }>;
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
    (p) =>
      p.approval_status === 'Approved & Dispatched' &&
      Number(p.total_pending) > 0 &&
      p.movement_category !== 'Non-Returnable'
  );

  function updateOutItem(idx: number, patch: Partial<OutwardItemDraft>) {
    setOutForm((prev) => ({
      ...prev,
      items: prev.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)),
    }));
  }

  function renderOutwardItemCard(item: OutwardItemDraft, idx: number, sectionIndex: number) {
    const isRet = item.movement_classification === 'returnable';
    return (
      <div
        key={idx}
        className={`p-3 rounded-lg border space-y-2.5 ${
          isRet ? 'bg-slate-50/70 border-slate-200' : 'bg-amber-50/30 border-amber-200/80'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/80">
          <div className="flex items-center gap-2">
            <span className="font-mono font-bold text-[#0F2342]">
              {isRet ? `A.${sectionIndex + 1}` : `B.${sectionIndex + 1}`}
            </span>
            <select
              value={item.movement_classification}
              onChange={(e) => {
                const nextCls = e.target.value as MovementClassification;
                updateOutItem(idx, {
                  movement_classification: nextCls,
                  purpose_name: nextCls === 'returnable' ? 'Repair' : 'Consumable Supply',
                  non_returnable_purpose: nextCls === 'non_returnable' ? 'Consumable Supply' : '',
                  expected_return_date:
                    nextCls === 'returnable' ? item.expected_return_date || outForm.expected_return_date : '',
                  expected_return_quantity: nextCls === 'returnable' ? item.quantity_outward : 0,
                });
              }}
              className="px-2 py-1 border border-slate-300 rounded bg-white font-semibold text-[#0F2342]"
            >
              <option value="returnable">Returnable</option>
              <option value="non_returnable">Non-Returnable</option>
            </select>
            <span className="text-[11px] text-slate-500">
              {isRet ? 'Tracked in Pending Returns' : 'Excluded from Return Tracker'}
            </span>
          </div>
          {outForm.items.length > 1 && (
            <button
              type="button"
              onClick={() => setOutForm((prev) => ({ ...prev, items: prev.items.filter((_, i) => i !== idx) }))}
              className="text-red-600 hover:text-red-700 inline-flex items-center gap-1 font-medium"
            >
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <div className="sm:col-span-4">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Select Asset (Optional)</label>
            <select
              value={item.asset_id}
              onChange={(e) => {
                const found = assets.find((a) => a.id === e.target.value);
                updateOutItem(idx, {
                  asset_id: e.target.value,
                  asset_name: found ? found.asset_name : item.asset_name,
                  asset_code: found ? found.asset_code : item.asset_code,
                  asset_category_id: found ? found.category_id : '',
                  serial_number: found?.serial_number || '',
                  unit: found?.unit || item.unit,
                  book_value: found?.purchase_cost ? String(found.purchase_cost) : item.book_value,
                });
              }}
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value="">Registered Asset or Custom Entry...</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.asset_code} — {a.asset_name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Item Name *</label>
            <input
              required
              value={item.asset_name}
              onChange={(e) => updateOutItem(idx, { asset_name: e.target.value })}
              placeholder="e.g. Patient Monitor"
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Asset Code</label>
            <input
              value={item.asset_code}
              onChange={(e) => updateOutItem(idx, { asset_code: e.target.value })}
              placeholder="BIO-001"
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Serial Number</label>
            <input
              value={item.serial_number}
              onChange={(e) => updateOutItem(idx, { serial_number: e.target.value })}
              placeholder="Optional"
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
            />
          </div>
          <div className="sm:col-span-1">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Qty *</label>
            <input
              type="number"
              min={1}
              required
              value={item.quantity_outward}
              onFocus={(e) => e.target.select()}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) => {
                const qty = Math.max(1, Number(e.target.value) || 1);
                updateOutItem(idx, {
                  quantity_outward: qty,
                  expected_return_quantity: isRet ? qty : 0,
                });
              }}
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <div className="sm:col-span-3">
            <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
              Vendor / Destination Override
            </label>
            <input
              value={item.destination_name}
              onChange={(e) => updateOutItem(idx, { destination_name: e.target.value })}
              placeholder={outForm.destination_name || 'Same as header'}
              className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
            />
          </div>

          {isRet ? (
            <>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Returnable Purpose *</label>
                <select
                  value={item.purpose_name}
                  onChange={(e) => updateOutItem(idx, { purpose_name: e.target.value })}
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {RETURNABLE_PURPOSES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                  Expected Return Date *
                </label>
                <input
                  type="date"
                  value={item.expected_return_date}
                  onChange={(e) => updateOutItem(idx, { expected_return_date: e.target.value })}
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Current Condition</label>
                <select
                  value={item.condition_before_outward}
                  onChange={(e) => updateOutItem(idx, { condition_before_outward: e.target.value })}
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="Good">Good</option>
                  <option value="Fair">Fair</option>
                  <option value="Needs Calibration">Needs Calibration</option>
                  <option value="Damaged">Damaged</option>
                  <option value="Under Maintenance">Under Maintenance</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                  Expected Return Remarks
                </label>
                <input
                  value={item.expected_return_remarks}
                  onChange={(e) => updateOutItem(idx, { expected_return_remarks: e.target.value })}
                  placeholder="Calibration cert required, etc."
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                  Non-Returnable Purpose *
                </label>
                <select
                  value={item.non_returnable_purpose}
                  onChange={(e) =>
                    updateOutItem(idx, {
                      non_returnable_purpose: e.target.value,
                      purpose_name: e.target.value,
                    })
                  }
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {NON_RETURNABLE_PURPOSES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-1">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Unit</label>
                <input
                  value={item.unit}
                  onChange={(e) => updateOutItem(idx, { unit: e.target.value })}
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                  Reason for Permanent Movement *
                </label>
                <input
                  value={item.non_returnable_reason}
                  onChange={(e) => updateOutItem(idx, { non_returnable_reason: e.target.value })}
                  placeholder="Beyond economic repair / consumed / transfer..."
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Est. Value ₹</label>
                <input
                  type="number"
                  min={0}
                  value={item.estimated_value}
                  onChange={(e) => updateOutItem(idx, { estimated_value: e.target.value })}
                  placeholder="0"
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono tabular-nums"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                  Book Value ₹ (Return: N/A)
                </label>
                <input
                  type="number"
                  min={0}
                  value={item.book_value}
                  onChange={(e) => updateOutItem(idx, { book_value: e.target.value })}
                  placeholder="0"
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono tabular-nums"
                />
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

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
              ? 'Tracks Returnable items only. Pending Quantity = Approved & Verified Returnable Qty − Accepted Returned Qty'
              : 'Supports item-level Returnable & Non-Returnable classification, mixed gate passes, and return linkage'}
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
                <th className="py-2.5 px-4">Classification · Purpose</th>
                <th className="py-2.5 px-4 text-right">Out / Ret / Pend</th>
                <th className="py-2.5 px-4">Approval Status</th>
                <th className="py-2.5 px-4">Return / Movement Status</th>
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
                outwardPasses.map((p) => {
                  const isPureNonRet = p.movement_category === 'Non-Returnable';
                  const isMixed = p.movement_category === 'Mixed';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono">
                        <div className="font-semibold text-[#0F2342]">{p.pass_number}</div>
                        <div className="text-[11px] text-slate-400">{p.request_number}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums">
                        <div>{formatDateDDMMYYYY(p.outward_date)}</div>
                        <div className="text-[11px] text-slate-400">
                          {isPureNonRet ? 'Expected: N/A' : `Due: ${formatDateDDMMYYYY(p.expected_return_date)}`}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">{p.department_name}</td>
                      <td className="py-2.5 px-4">{p.vendor_name || p.destination_name}</td>
                      <td className="py-2.5 px-4">
                        <div
                          className={`font-semibold ${
                            isMixed
                              ? 'text-amber-700'
                              : isPureNonRet
                                ? 'text-slate-700'
                                : 'text-[#0D9488]'
                          }`}
                        >
                          {p.movement_category || 'Returnable'}
                        </div>
                        <div className="text-[11px] text-slate-500">{p.purpose_name}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {isPureNonRet ? (
                          <span>
                            <strong>{p.total_outward}</strong> / N/A / N/A
                          </span>
                        ) : (
                          <span>
                            <strong>{p.total_outward}</strong> / {p.total_returned} /{' '}
                            <span
                              className={
                                Number(p.total_pending) > 0 ? 'text-[#D97706] font-bold' : 'text-[#16A34A]'
                              }
                            >
                              {p.total_pending}
                            </span>
                          </span>
                        )}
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
                                  : p.computed_status === 'Non-Returnable'
                                    ? 'text-slate-600'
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
                          !isPureNonRet &&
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
                  );
                })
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
                <th className="py-2.5 px-4">Approval Status</th>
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
                  <td className="py-2.5 px-4 font-semibold text-slate-700">{p.approval_status}</td>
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

      {/* MODE 3: PARTIAL ASSET RETURN TRACKER */}
      {mode === 'returns' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="font-semibold text-[#16A34A]">● Green: Fully Returned</span>
              <span className="font-semibold text-[#D97706]">● Yellow: Partially Returned / Pending</span>
              <span className="font-semibold text-[#DC2626]">● Red: Overdue</span>
              <span className="font-semibold text-[#2563EB]">● Blue: Approval Pending</span>
            </div>
            <span className="text-[11px] text-slate-500">
              Non-Returnable items are automatically excluded from return tracking.
            </span>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Outward Pass No</th>
                <th className="py-2.5 px-4">Outward Date</th>
                <th className="py-2.5 px-4">Department</th>
                <th className="py-2.5 px-4">Vendor</th>
                <th className="py-2.5 px-4">Returnable Assets</th>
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
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">{row.days_outstanding}</td>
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

      {/* ENHANCED OUTWARD GATE PASS MODAL */}
      {showOutwardModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-6xl w-full p-6 my-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <div>
                <h3 className="text-lg font-bold text-[#0F2342]">
                  {isReviewingDraft
                    ? 'Draft Review & Confirmation — Outward Gate Pass'
                    : 'Create Outward Gate Pass Request (Mixed Returnable / Non-Returnable)'}
                </h3>
                <p className="text-xs text-slate-500">
                  {isReviewingDraft
                    ? 'Review all Returnable and Non-Returnable line items before submitting for multi-level approval.'
                    : 'Classify each individual item as Returnable or Non-Returnable. Mixed transactions are supported.'}
                </p>
              </div>
              <button onClick={() => setShowOutwardModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {!isReviewingDraft ? (
              <form onSubmit={handleProceedToReview} className="space-y-5 text-xs">
                {/* Header Details */}
                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-3">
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
                    <label className="block font-semibold text-slate-700 mb-1">Primary Outward Purpose *</label>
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
                    <label className="block font-semibold text-slate-700 mb-1">Default Expected Return Date</label>
                    <input
                      type="date"
                      value={outForm.expected_return_date}
                      onChange={(e) => setOutForm({ ...outForm, expected_return_date: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Registered Vendor</label>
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
                    <label className="block font-semibold text-slate-700 mb-1">Destination / Vendor Name *</label>
                    <input
                      required
                      value={outForm.destination_name}
                      onChange={(e) => setOutForm({ ...outForm, destination_name: e.target.value })}
                      placeholder="Vendor / Recipient Name"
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
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
                    <input
                      value={outForm.remarks}
                      onChange={(e) => setOutForm({ ...outForm, remarks: e.target.value })}
                      placeholder="General instructions for approval / security gate"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">
                      Supporting Documents (Quotation / Disposal Approval / Challan)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer inline-flex items-center gap-1.5 font-semibold text-[#0F2342]">
                        <Paperclip className="w-3.5 h-3.5" />
                        {uploadingDoc ? 'Uploading...' : 'Attach Document (Max 5 MB)'}
                        <input
                          type="file"
                          className="hidden"
                          disabled={uploadingDoc}
                          onChange={handleFileUpload}
                        />
                      </label>
                      {attachments.map((att) => (
                        <span
                          key={att.id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-teal-50 border border-teal-200 rounded text-[#0F2342]"
                        >
                          <FileText className="w-3 h-3 text-[#0D9488]" />
                          <span className="max-w-[140px] truncate">{att.file_name}</span>
                          <button
                            type="button"
                            onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                            className="text-slate-400 hover:text-red-600"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Add Item Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
                  <div className="font-bold text-sm text-[#0F2342]">Item Classification &amp; Line Items</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setOutForm((prev) => ({
                          ...prev,
                          items: [
                            ...prev.items,
                            makeBlankOutwardItem('returnable', {
                              expected_return_date: prev.expected_return_date,
                            }),
                          ],
                        }))
                      }
                      className="px-3 py-1.5 bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-lg font-semibold inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Returnable Item
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOutForm((prev) => ({
                          ...prev,
                          items: [...prev.items, makeBlankOutwardItem('non_returnable')],
                        }))
                      }
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Non-Returnable Item
                    </button>
                  </div>
                </div>

                {/* Section A: Returnable Items */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-[#0F2342] text-xs uppercase tracking-wide">
                      Section A: Returnable Items ({draftSummary.returnableCount} line(s) ·{' '}
                      {draftSummary.totalReturnableQty} qty)
                    </h4>
                  </div>
                  {draftSummary.returnableCount === 0 ? (
                    <div className="p-3 text-center text-slate-400 border border-dashed border-slate-200 rounded-lg">
                      No returnable items in this gate pass.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {outForm.items
                        .map((item, idx) => ({ item, idx }))
                        .filter((x) => x.item.movement_classification === 'returnable')
                        .map((x, sIdx) => renderOutwardItemCard(x.item, x.idx, sIdx))}
                    </div>
                  )}
                </div>

                {/* Section B: Non-Returnable Items */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-[#0F2342] text-xs uppercase tracking-wide">
                      Section B: Non-Returnable Items ({draftSummary.nonReturnableCount} line(s) ·{' '}
                      {draftSummary.totalNonReturnableQty} qty)
                    </h4>
                  </div>
                  {draftSummary.nonReturnableCount === 0 ? (
                    <div className="p-3 text-center text-slate-400 border border-dashed border-slate-200 rounded-lg">
                      No non-returnable items in this gate pass.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {outForm.items
                        .map((item, idx) => ({ item, idx }))
                        .filter((x) => x.item.movement_classification === 'non_returnable')
                        .map((x, sIdx) => renderOutwardItemCard(x.item, x.idx, sIdx))}
                    </div>
                  )}
                </div>

                {/* Dynamic Transaction Summary */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                  <h4 className="font-bold text-[#0F2342] mb-2">Transaction Summary</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-white border border-slate-200 rounded-lg p-3">
                      <span className="text-[11px] text-slate-500 block">Total Returnable Items</span>
                      <strong className="text-lg font-mono tabular-nums text-[#0D9488]">
                        {draftSummary.totalReturnableQty}
                      </strong>
                      <span className="text-[11px] text-slate-400 ml-1">
                        ({draftSummary.returnableCount} line{draftSummary.returnableCount === 1 ? '' : 's'})
                      </span>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-lg p-3">
                      <span className="text-[11px] text-slate-500 block">Total Non-Returnable Items</span>
                      <strong className="text-lg font-mono tabular-nums text-amber-700">
                        {draftSummary.totalNonReturnableQty}
                      </strong>
                      <span className="text-[11px] text-slate-400 ml-1">
                        ({draftSummary.nonReturnableCount} line{draftSummary.nonReturnableCount === 1 ? '' : 's'})
                      </span>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-lg p-3">
                      <span className="text-[11px] text-slate-500 block">Total Items Going Out</span>
                      <strong className="text-lg font-mono tabular-nums text-[#0F2342]">
                        {draftSummary.totalOutQty}
                      </strong>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-lg p-3">
                      <span className="text-[11px] text-slate-500 block">Total Expected Return Qty</span>
                      <strong className="text-lg font-mono tabular-nums text-[#16A34A]">
                        {draftSummary.totalExpectedReturnQty}
                      </strong>
                    </div>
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
                    className="px-5 py-2 bg-[#0F2342] hover:bg-[#19345E] text-white font-semibold rounded-lg"
                  >
                    Review Draft &amp; Summary →
                  </button>
                </div>
              </form>
            ) : (
              /* STEP 2: DRAFT REVIEW & CONFIRMATION SCREEN */
              <div className="space-y-4 text-xs">
                {draftSummary.hasDisposalAsset && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-amber-900">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>Asset Disposal Governance Notice:</strong> Registered fixed assets marked for permanent
                      Disposal, Scrap, Donation, Sale, or Write-off will remain in the Asset Register (status{' '}
                      <em>Pending Disposal Approval</em>) until final approval and security gate exit confirmation.
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div>
                    <span className="text-slate-400 block">Outward Date</span>
                    <strong className="font-mono">{formatDateDDMMYYYY(outForm.outward_date)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Department</span>
                    <strong>
                      {(masters.departments || []).find((d) => d.id === outForm.requesting_department_id)?.name || '—'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Destination / Vendor</span>
                    <strong>{outForm.destination_name}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Attachments</span>
                    <strong>{attachments.length} file(s)</strong>
                  </div>
                </div>

                {/* Section A Review */}
                <div>
                  <h4 className="font-bold text-[#0F2342] mb-1.5">Section A: Returnable Items</h4>
                  {draftSummary.returnableCount === 0 ? (
                    <p className="text-slate-400 italic">None</p>
                  ) : (
                    <table className="w-full text-left border border-slate-200 rounded">
                      <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3">Code / Serial</th>
                          <th className="py-2 px-3">Purpose</th>
                          <th className="py-2 px-3">Destination</th>
                          <th className="py-2 px-3">Expected Return</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {outForm.items
                          .filter((i) => i.movement_classification === 'returnable')
                          .map((it, idx) => (
                            <tr key={idx}>
                              <td className="py-2 px-3 font-medium">{it.asset_name}</td>
                              <td className="py-2 px-3 font-mono text-slate-500">
                                {it.asset_code || '—'} {it.serial_number ? `/ ${it.serial_number}` : ''}
                              </td>
                              <td className="py-2 px-3">{it.purpose_name}</td>
                              <td className="py-2 px-3">{it.destination_name || outForm.destination_name}</td>
                              <td className="py-2 px-3 font-mono">
                                {formatDateDDMMYYYY(it.expected_return_date || outForm.expected_return_date)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-bold">{it.quantity_outward}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Section B Review */}
                <div>
                  <h4 className="font-bold text-[#0F2342] mb-1.5">Section B: Non-Returnable Items</h4>
                  {draftSummary.nonReturnableCount === 0 ? (
                    <p className="text-slate-400 italic">None</p>
                  ) : (
                    <table className="w-full text-left border border-slate-200 rounded">
                      <thead className="bg-slate-50 border-b border-slate-200">
                        <tr>
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3">Purpose &amp; Reason</th>
                          <th className="py-2 px-3">Destination</th>
                          <th className="py-2 px-3">Expected Return</th>
                          <th className="py-2 px-3 text-right">Est. Value</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {outForm.items
                          .filter((i) => i.movement_classification === 'non_returnable')
                          .map((it, idx) => (
                            <tr key={idx}>
                              <td className="py-2 px-3 font-medium">{it.asset_name}</td>
                              <td className="py-2 px-3">
                                <strong>{it.non_returnable_purpose}</strong>
                                <div className="text-[11px] text-slate-500">{it.non_returnable_reason}</div>
                              </td>
                              <td className="py-2 px-3">{it.destination_name || outForm.destination_name}</td>
                              <td className="py-2 px-3 text-slate-500">Not Applicable</td>
                              <td className="py-2 px-3 text-right font-mono">
                                {it.estimated_value ? formatINR(Number(it.estimated_value)) : '—'}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-bold">
                                {it.quantity_outward} {it.unit}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Final Transaction Summary Table */}
                <table className="w-full max-w-md border border-slate-200 rounded overflow-hidden">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3 text-left">Transaction Summary</th>
                      <th className="py-2 px-3 text-right">Quantity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    <tr>
                      <td className="py-1.5 px-3 font-sans">Total Returnable Items</td>
                      <td className="py-1.5 px-3 text-right font-bold text-[#0D9488]">
                        {draftSummary.totalReturnableQty}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans">Total Non-Returnable Items</td>
                      <td className="py-1.5 px-3 text-right font-bold text-amber-700">
                        {draftSummary.totalNonReturnableQty}
                      </td>
                    </tr>
                    <tr className="bg-slate-50">
                      <td className="py-1.5 px-3 font-sans font-semibold">Total Items Going Out</td>
                      <td className="py-1.5 px-3 text-right font-bold text-[#0F2342]">{draftSummary.totalOutQty}</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 px-3 font-sans">Total Expected Return Quantity</td>
                      <td className="py-1.5 px-3 text-right font-bold text-[#16A34A]">
                        {draftSummary.totalExpectedReturnQty}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setIsReviewingDraft(false)}
                    className="px-4 py-2 border border-slate-300 rounded-lg font-semibold"
                  >
                    ← Back to Edit Draft
                  </button>
                  <button
                    type="button"
                    disabled={submittingOutward}
                    onClick={handleSubmitOutward}
                    className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {submittingOutward ? 'Submitting...' : 'Confirm & Submit Outward Pass'}
                  </button>
                </div>
              </div>
            )}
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
                  <label className="block font-semibold text-slate-700 mb-1">
                    Link Outward Pass (Returnable Items Only)
                  </label>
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

              {mixedInfoNotice && (
                <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-blue-800">
                  {mixedInfoNotice}
                </div>
              )}

              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-bold text-[#0F2342]">Received Quantities &amp; Reconciliation</h4>
                  <span className="text-[11px] text-slate-500">
                    Accepted + Rejected cannot exceed Received. Rejected units stay pending on the outward pass.
                  </span>
                </div>
                {inForm.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-end bg-slate-50 p-2.5 rounded border border-slate-200"
                  >
                    <div className="col-span-3">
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
                      <label className="block text-[10px] text-slate-500 mb-0.5">Condition on Return</label>
                      <select
                        value={item.condition_on_return}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInForm((prev) => ({
                            ...prev,
                            items: prev.items.map((it, i) => (i === idx ? { ...it, condition_on_return: val } : it)),
                          }));
                        }}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="Good">Good</option>
                        <option value="Partially Functional">Partially Functional</option>
                        <option value="Needs Calibration">Needs Calibration</option>
                        <option value="Damaged">Damaged</option>
                      </select>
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
                        max={
                          item.pending_max > 0
                            ? Math.min(item.quantity_received, item.pending_max)
                            : item.quantity_received
                        }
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
                    <div className="col-span-1">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Rej Qty</label>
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

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={inForm.submit_for_approval}
                    onChange={(e) => setInForm({ ...inForm, submit_for_approval: e.target.checked })}
                  />
                  Submit through Inward Approval Workflow (instead of immediate finalization)
                </label>
                <div className="flex gap-2">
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
                    {submittingInward
                      ? 'Saving...'
                      : inForm.submit_for_approval
                        ? 'Submit for Inward Approval'
                        : 'Confirm Inward & Reconcile'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* OUTWARD DETAIL & LINKED PARTIAL RETURNS MODAL */}
      {outwardDetail && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto space-y-5 text-xs">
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
                <strong className="font-mono">
                  {outwardDetail.pass.has_returnable === false
                    ? 'Not Applicable'
                    : formatDateDDMMYYYY(outwardDetail.pass.expected_return_date)}
                </strong>
              </div>
              <div>
                <span className="text-slate-400 block">Approval Status</span>
                <strong>{outwardDetail.pass.approval_status}</strong>
              </div>
            </div>

            {/* Section A: Returnable Items */}
            {outwardDetail.items.some((it) => it.movement_classification !== 'non_returnable') && (
              <div>
                <h4 className="font-bold text-[#0F2342] mb-2">Section A: Returnable Items &amp; Reconciliation</h4>
                <table className="w-full text-left border border-slate-200 rounded">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Asset</th>
                      <th className="py-2 px-3">Purpose</th>
                      <th className="py-2 px-3">Expected Return</th>
                      <th className="py-2 px-3 text-right">Outward</th>
                      <th className="py-2 px-3 text-right">Returned</th>
                      <th className="py-2 px-3 text-right">Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {outwardDetail.items
                      .filter((it) => it.movement_classification !== 'non_returnable')
                      .map((it) => (
                        <tr key={it.id}>
                          <td className="py-2 px-3 font-medium">
                            {it.asset_name}
                            {it.serial_number && (
                              <div className="text-[11px] font-mono text-slate-400">SN: {it.serial_number}</div>
                            )}
                          </td>
                          <td className="py-2 px-3">{it.purpose_name || outwardDetail.pass.purpose_name}</td>
                          <td className="py-2 px-3 font-mono">
                            {formatDateDDMMYYYY(it.expected_return_date || outwardDetail.pass.expected_return_date)}
                          </td>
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
            )}

            {/* Section B: Non-Returnable Items */}
            {outwardDetail.items.some((it) => it.movement_classification === 'non_returnable') && (
              <div>
                <h4 className="font-bold text-[#0F2342] mb-2">Section B: Non-Returnable Items (Permanent Outward)</h4>
                <table className="w-full text-left border border-slate-200 rounded">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Item</th>
                      <th className="py-2 px-3">Purpose &amp; Reason</th>
                      <th className="py-2 px-3">Expected Return</th>
                      <th className="py-2 px-3">Lifecycle</th>
                      <th className="py-2 px-3 text-right">Est. Value</th>
                      <th className="py-2 px-3 text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {outwardDetail.items
                      .filter((it) => it.movement_classification === 'non_returnable')
                      .map((it) => (
                        <tr key={it.id}>
                          <td className="py-2 px-3 font-medium">{it.asset_name}</td>
                          <td className="py-2 px-3">
                            <strong>{it.non_returnable_purpose || it.purpose_name}</strong>
                            {it.non_returnable_reason && (
                              <div className="text-[11px] text-slate-500">{it.non_returnable_reason}</div>
                            )}
                          </td>
                          <td className="py-2 px-3 text-slate-500">Not Applicable</td>
                          <td className="py-2 px-3">{it.lifecycle_status || 'Recorded'}</td>
                          <td className="py-2 px-3 text-right font-mono">
                            {it.estimated_value ? formatINR(Number(it.estimated_value)) : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">
                            {it.quantity_outward} {it.unit || 'Nos'}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Supporting Attachments */}
            {outwardDetail.attachments && outwardDetail.attachments.length > 0 && (
              <div>
                <h4 className="font-bold text-[#0F2342] mb-2">
                  Supporting Documents ({outwardDetail.attachments.length})
                </h4>
                <div className="flex flex-wrap gap-2">
                  {outwardDetail.attachments.map((doc) => (
                    <button
                      key={doc.id}
                      onClick={() => downloadDocument(doc.id, doc.file_name)}
                      className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 text-[#0F2342]"
                    >
                      <Download className="w-3.5 h-3.5 text-[#0D9488]" />
                      <span>{doc.file_name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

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
