export interface DefaultEmailRule {
  event_key: string;
  event_name: string;
  event_description: string;
  is_enabled: boolean;
  recipient_roles: string[];
  recipient_emails: string;
  notify_requester: boolean;
  notify_department_hod: boolean;
  notify_biomedical: boolean;
  notify_it: boolean;
  notify_admin: boolean;
  notify_security: boolean;
  notify_accounts: boolean;
  notify_vendor: boolean;
  reminder_days_before: number;
  overdue_escalation_days: number;
}

export interface DefaultEmailTemplate {
  template_key: string;
  event_key: string;
  template_name: string;
  subject_template: string;
  body_html_template: string;
  body_text_template: string;
}

export const DEFAULT_EMAIL_RULES: DefaultEmailRule[] = [
  {
    event_key: 'outward_created',
    event_name: 'Outward Gate Pass Created',
    event_description: 'Triggered when a new Outward Gate Pass is created and submitted for multi-level approval.',
    is_enabled: true,
    recipient_roles: ['Department HOD'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: false,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'outward_approval_required',
    event_name: 'Approval Required Notification',
    event_description: 'Sent to the active step approver role when an Outward or Inward pass awaits sign-off.',
    is_enabled: true,
    recipient_roles: ['Department HOD', 'Biomedical Department', 'Administration Department'],
    recipient_emails: '',
    notify_requester: false,
    notify_department_hod: true,
    notify_biomedical: true,
    notify_it: false,
    notify_admin: true,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'outward_approved',
    event_name: 'Outward Gate Pass Approved',
    event_description: 'Sent to requester and Security Gate when final approval is completed.',
    is_enabled: true,
    recipient_roles: ['Security Gate Operator'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: false,
    notify_security: true,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'outward_rejected',
    event_name: 'Outward Gate Pass Rejected',
    event_description: 'Sent when an Outward Gate Pass is rejected at any approval level.',
    is_enabled: true,
    recipient_roles: [],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: false,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'outward_sent_back',
    event_name: 'Outward Gate Pass Sent Back for Correction',
    event_description: 'Sent when an approver returns an Outward Gate Pass for correction.',
    is_enabled: true,
    recipient_roles: [],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: false,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: false,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'outward_dispatched',
    event_name: 'Security Gate Dispatch Confirmation',
    event_description: 'Sent when Security Gate physically verifies and dispatches an outward gate pass.',
    is_enabled: true,
    recipient_roles: ['Administration Department'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: true,
    notify_security: true,
    notify_accounts: false,
    notify_vendor: true,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'returnable_reminder',
    event_name: 'Returnable Item Return Reminder',
    event_description: 'Daily reminder for Returnable items approaching their Expected Return Date. Excludes Non-Returnable items.',
    is_enabled: true,
    recipient_roles: [],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: true,
    notify_it: false,
    notify_admin: false,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: true,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'returnable_overdue',
    event_name: 'Returnable Item Overdue Alert',
    event_description: 'Escalation alert when Returnable items pass Expected Return Date with pending balance.',
    is_enabled: true,
    recipient_roles: ['Hospital Administrator'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: true,
    notify_it: false,
    notify_admin: true,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: true,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'inward_created',
    event_name: 'Inward Gate Pass / Return Submitted',
    event_description: 'Sent when an Inward Gate Pass or Return Receipt is recorded or queued for verification.',
    is_enabled: true,
    recipient_roles: ['Department HOD'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: false,
    notify_security: true,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'inward_verified',
    event_name: 'Inward Verification & Return Reconciled',
    event_description: 'Sent on partial or full return reconciliation and inward acceptance.',
    is_enabled: true,
    recipient_roles: [],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: true,
    notify_it: false,
    notify_admin: false,
    notify_security: false,
    notify_accounts: false,
    notify_vendor: false,
    reminder_days_before: 2,
    overdue_escalation_days: 1,
  },
  {
    event_key: 'non_returnable_approved',
    event_name: 'Non-Returnable Disposal / Permanent Movement Approved',
    event_description: 'Sent when a Non-Returnable item movement or disposal receives final approval.',
    is_enabled: true,
    recipient_roles: ['Accounts Department', 'Administration Department'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: true,
    notify_security: true,
    notify_accounts: true,
    notify_vendor: false,
    reminder_days_before: 0,
    overdue_escalation_days: 0,
  },
  {
    event_key: 'non_returnable_dispatched',
    event_name: 'Non-Returnable Item Permanently Dispatched',
    event_description: 'Sent when Non-Returnable items physically leave hospital premises after Security verification.',
    is_enabled: true,
    recipient_roles: ['Accounts Department', 'Administration Department', 'Management / Auditor'],
    recipient_emails: '',
    notify_requester: true,
    notify_department_hod: true,
    notify_biomedical: false,
    notify_it: false,
    notify_admin: true,
    notify_security: true,
    notify_accounts: true,
    notify_vendor: true,
    reminder_days_before: 0,
    overdue_escalation_days: 0,
  },
];

export const DEFAULT_EMAIL_TEMPLATES: DefaultEmailTemplate[] = DEFAULT_EMAIL_RULES.map((r) => ({
  template_key: `tpl_${r.event_key}`,
  event_key: r.event_key,
  template_name: `${r.event_name} Template`,
  subject_template: `[HAM-GPMS] {{event_title}} — {{pass_number}} ({{department_name}})`,
  body_html_template: `
<div style="font-family:Segoe UI,Arial,sans-serif;color:#0F2342;max-width:680px;margin:0 auto;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;">
  <div style="background:#0F2342;color:#FFFFFF;padding:18px 24px;">
    <div style="font-size:12px;color:#5EEAD4;letter-spacing:0.5px;">HARIA L G ROTARY HOSPITAL · HAM-GPMS</div>
    <h2 style="margin:6px 0 0;font-size:18px;">{{event_title}}</h2>
  </div>
  <div style="padding:20px 24px;font-size:13px;line-height:1.55;">
    <p>{{summary_message}}</p>
    <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:12px;">
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Gate Pass No</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{pass_number}}</td></tr>
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Department</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{department_name}}</td></tr>
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Vendor / Destination</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{destination_name}}</td></tr>
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Total Outward Qty</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{total_outward_qty}} (Returnable: {{total_returnable_qty}} | Non-Returnable: {{total_non_returnable_qty}})</td></tr>
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Expected Inward Qty</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{total_expected_return_qty}}</td></tr>
      <tr><td style="padding:6px 8px;border:1px solid #E2E8F0;background:#F8FAFC;font-weight:600;">Status / Remarks</td><td style="padding:6px 8px;border:1px solid #E2E8F0;">{{status_text}} {{remarks_text}}</td></tr>
    </table>
    {{items_html}}
    <div style="margin-top:20px;">
      <a href="{{app_link}}" style="display:inline-block;background:#0D9488;color:#FFFFFF;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600;font-size:12px;">Open Authenticated HAM-GPMS Portal</a>
    </div>
    <p style="margin-top:18px;font-size:11px;color:#64748B;">Please sign in with your hospital credentials to review or take action. Automated notification — do not reply directly unless configured.</p>
  </div>
</div>`,
  body_text_template: `HARIA L G ROTARY HOSPITAL — HAM-GPMS
{{event_title}}
Gate Pass: {{pass_number}}
Department: {{department_name}}
Destination: {{destination_name}}
Total Outward: {{total_outward_qty}} | Returnable: {{total_returnable_qty}} | Non-Returnable: {{total_non_returnable_qty}} | Expected Return: {{total_expected_return_qty}}
Status: {{status_text}}
{{summary_message}}
{{items_text}}
Portal Link: {{app_link}}`,
}));
