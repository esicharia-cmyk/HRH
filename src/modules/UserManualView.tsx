import { useMemo, useState } from 'react';
import { ArrowRight, BookOpen, Printer, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

type ManualLang = 'bilingual' | 'en' | 'hi';

interface ManualStep {
  enTitle: string;
  hiTitle: string;
  enDetail: string;
  hiDetail: string;
}

interface ManualChapter {
  id: string;
  number: string;
  tabTarget?: string;
  perm?: [string, string];
  enTitle: string;
  hiTitle: string;
  enSummary: string;
  hiSummary: string;
  enRoles: string;
  hiRoles: string;
  steps: ManualStep[];
  enNote?: string;
  hiNote?: string;
}

const HOSPITAL_LOGO = '/assets/aistudio/images__1__8fb03729.jfif';

const MANUAL_CHAPTERS: ManualChapter[] = [
  {
    id: 'overview-login',
    number: '01',
    tabTarget: 'dashboard',
    perm: ['dashboard', 'view'],
    enTitle: 'System Overview, Login & Password Security',
    hiTitle: 'प्रणाली परिचय, लॉगिन और पासवर्ड सुरक्षा',
    enSummary:
      'HAM-GPMS (Hospital Asset & Gate Pass Management System) manages hospital equipment lifecycle, department custody, outward/inward gate passes, multi-level approvals, and physical security verification in Indian Standard Time (Asia/Kolkata, DD-MM-YYYY, ₹ INR).',
    hiSummary:
      'HAM-GPMS (अस्पताल संपत्ति एवं गेट पास प्रबंधन प्रणाली) अस्पताल के सभी उपकरणों, विभागीय कस्टडी, आवक-बाह्य गेट पास, बहु-स्तरीय अनुमोदन और सुरक्षा द्वार सत्यापन का प्रबंधन भारतीय समय (IST, DD-MM-YYYY, ₹) के अनुसार करती है।',
    enRoles: 'All Authorized Hospital Users',
    hiRoles: 'सभी अधिकृत अस्पताल उपयोगकर्ता',
    steps: [
      {
        enTitle: 'Sign In to HAM-GPMS',
        hiTitle: 'HAM-GPMS में लॉगिन करें',
        enDetail:
          'Open the portal and enter your Username, Hospital Email, or Employee ID along with your password, then click Sign In.',
        hiDetail:
          'पोर्टल खोलें और अपना यूज़रनेम, अस्पताल ईमेल या कर्मचारी आईडी तथा पासवर्ड दर्ज करके "Sign In" पर क्लिक करें।',
      },
      {
        enTitle: 'First-Time Forced Password Change',
        hiTitle: 'प्रथम लॉगिन पर पासवर्ड बदलना',
        enDetail:
          'If your account was newly created or reset by an administrator, set a strong new password immediately before accessing hospital modules.',
        hiDetail:
          'यदि आपका खाता नया बना है या एडमिन द्वारा रीसेट किया गया है, तो मॉड्यूल उपयोग करने से पहले तुरंत नया सुरक्षित पासवर्ड सेट करें।',
      },
      {
        enTitle: 'Update Password Anytime & Logout',
        hiTitle: 'पासवर्ड अपडेट और लॉगआउट',
        enDetail:
          'Use the Password button in the top navigation bar to update your credentials at any time. Always click Logout when leaving shared nursing or security desk terminals.',
        hiDetail:
          'ऊपरी बार में "Password" बटन से आप कभी भी पासवर्ड बदल सकते हैं। साझा नर्सिंग या सुरक्षा डेस्क टर्मिनल छोड़ते समय हमेशा "Logout" पर क्लिक करें।',
      },
    ],
    enNote:
      'Accounts marked Inactive or Suspended, or past their Account Expiry Date, are blocked automatically at sign-in.',
    hiNote:
      'निष्क्रिय (Inactive), निलंबित या समाप्त अवधि वाले खातों का लॉगिन स्वतः अवरुद्ध हो जाता है।',
  },
  {
    id: 'roles-permissions',
    number: '02',
    tabTarget: 'users',
    perm: ['users', 'view'],
    enTitle: 'Hospital Roles & Access Governance',
    hiTitle: 'अस्पताल भूमिकाएँ और अधिकार नियंत्रण',
    enSummary:
      'Access across HAM-GPMS is governed by 13 role profiles. Sidebar modules and action buttons appear strictly based on permissions granted to your role.',
    hiSummary:
      'HAM-GPMS में सभी कार्य 13 भूमिकाओं (Roles) के अनुसार नियंत्रित हैं। साइडबार के विकल्प और एक्शन बटन केवल आपकी भूमिका को दी गई अनुमति के अनुसार दिखाई देते हैं।',
    enRoles: 'Super Administrator, Hospital Administrator',
    hiRoles: 'सुपर एडमिनिस्ट्रेटर, अस्पताल एडमिनिस्ट्रेटर',
    steps: [
      {
        enTitle: 'Administrative & Audit Roles',
        hiTitle: 'प्रशासनिक और ऑडिट भूमिकाएँ',
        enDetail:
          'Super Administrator has full authority over users, masters, workflows, and settings. Hospital Administrator oversees operations and approvals. Management / Auditor holds read-only access to dashboards, reports, and the audit trail.',
        hiDetail:
          'Super Administrator के पास उपयोगकर्ता, मास्टर, वर्कफ़्लो और सेटिंग्स के पूर्ण अधिकार होते हैं। Hospital Administrator संचालन व अनुमोदन देखते हैं। Management / Auditor डैशबोर्ड, रिपोर्ट और ऑडिट ट्रेल केवल देख व निर्यात कर सकते हैं।',
      },
      {
        enTitle: 'Clinical, Technical & Support Departments',
        hiTitle: 'क्लीनिकल, तकनीकी और सहायक विभाग',
        enDetail:
          'Biomedical Department manages medical/lab/OT equipment; IT Department manages computers, servers, and licenses; Maintenance handles electrical/HVAC; Purchase handles vendor onboarding and new inward receipts; Accounts reviews repair costs and valuations; Department HOD approves departmental requests.',
        hiDetail:
          'Biomedical Department मेडिकल/लैब/ओटी उपकरण, IT Department कंप्यूटर/सर्वर/लाइसेंस, Maintenance इलेक्ट्रिकल/HVAC, Purchase वेंडर व नई खरीद की आवक, Accounts लागत समीक्षा, और Department HOD विभागीय अनुरोधों का अनुमोदन करते हैं।',
      },
      {
        enTitle: 'Security Gate Operations',
        hiTitle: 'सुरक्षा द्वार संचालन',
        enDetail:
          'Security Supervisor and Security Gate Operator verify physical inward and outward movement at the gate. Approved quantities are locked and cannot be altered at the gate.',
        hiDetail:
          'Security Supervisor और Security Gate Operator मुख्य द्वार पर भौतिक आवक-जावक की जाँच करते हैं। अनुमोदित मात्रा (Approved Qty) लॉक रहती है और गेट पर बदली नहीं जा सकती।',
      },
    ],
  },
  {
    id: 'dashboard-search',
    number: '03',
    tabTarget: 'dashboard',
    perm: ['dashboard', 'view'],
    enTitle: 'Dashboard Metrics & Quick Global Jump',
    hiTitle: 'डैशबोर्ड संकेतक और त्वरित खोज',
    enSummary:
      'Monitor real-time hospital asset counts, outside-campus balances, overdue returns, pending approvals, and monthly movement charts from one screen.',
    hiSummary:
      'एक ही स्क्रीन से अस्पताल की कुल संपत्तियों, परिसर के बाहर भेजे गए उपकरणों, विलंबित वापसी, लंबित अनुमोदन और मासिक आवाजाही ग्राफ की निगरानी करें।',
    enRoles: 'All Roles with Dashboard Access',
    hiRoles: 'डैशबोर्ड अनुमति वाले सभी उपयोगकर्ता',
    steps: [
      {
        enTitle: 'Review KPI Summary Cards',
        hiTitle: 'मुख्य KPI कार्ड्स की समीक्षा',
        enDetail:
          'Check Total Assets (Fixed, Tangible, Intangible), Pending Return Qty, Overdue Return Qty, Assets Under Repair, and Pending Approvals. Click any action link on a card to jump straight to that module.',
        hiDetail:
          'कुल संपत्ति (Fixed, Tangible, Intangible), लंबित वापसी मात्रा, विलंबित वापसी, मरम्मत अधीन उपकरण और लंबित अनुमोदन देखें। संबंधित मॉड्यूल खोलने के लिए कार्ड लिंक पर क्लिक करें।',
      },
      {
        enTitle: 'Global Jump Search Bar',
        hiTitle: 'ऊपरी त्वरित खोज (Global Search)',
        enDetail:
          'Type OUT/ to jump to Outward Gate Passes, IN/ for Inward Gate Passes, TRF/ for Transfers, REP/ for Repairs, or an Asset Code (e.g., HLGRH-AST-0001) in the top search bar and press Enter.',
        hiDetail:
          'ऊपरी खोज बॉक्स में OUT/ (बाह्य पास), IN/ (आवक पास), TRF/ (स्थानांतरण), REP/ (मरम्मत) या संपत्ति कोड (जैसे HLGRH-AST-0001) लिखकर Enter दबाएँ।',
      },
    ],
  },
  {
    id: 'asset-registry',
    number: '04',
    tabTarget: 'assets',
    perm: ['assets', 'view'],
    enTitle: 'Asset Management, Custody, Licenses & QR Scan',
    hiTitle: 'संपत्ति प्रबंधन, कस्टडी, लाइसेंस और क्यूआर स्कैन',
    enSummary:
      'Register fixed medical equipment, portable tangible assets, and software licenses; upload invoices/AMC records; assign department custody; and inspect QR movement history.',
    hiSummary:
      'मेडिकल उपकरण, पोर्टेबल संपत्ति और सॉफ्टवेयर लाइसेंस पंजीकृत करें, चालान/AMC दस्तावेज़ अपलोड करें, विभागीय कस्टडी सौंपें और QR कोड द्वारा पूरा इतिहास देखें।',
    enRoles: 'Biomedical, IT, Maintenance, Purchase, Administration',
    hiRoles: 'बायोमेडिकल, आईटी, मेंटेनेंस, परचेज, प्रशासन',
    steps: [
      {
        enTitle: 'Register or Bulk-Import Assets',
        hiTitle: 'नई संपत्ति जोड़ना या Excel से आयात',
        enDetail:
          'Go to Asset Management -> Add Asset to enter asset code, category, serial number, purchase cost, warranty/AMC dates, department, and custodian. Use Import Excel for batch onboarding or Export Excel to download the filtered register.',
        hiDetail:
          'Asset Management -> Add Asset पर जाकर संपत्ति कोड, श्रेणी, सीरियल नंबर, लागत, वारंटी/AMC तिथियाँ, विभाग और कस्टोडियन भरें। एक साथ कई संपत्तियाँ जोड़ने के लिए Import Excel का उपयोग करें।',
      },
      {
        enTitle: 'Assign Custody & Upload Documents',
        hiTitle: 'कस्टडी आवंटन और दस्तावेज़ अपलोड',
        enDetail:
          'Open the Custody tab to assign an asset to a department, location, and employee. Open any asset Detail view to upload Tax Invoices, Calibration Certificates, or Warranty Cards.',
        hiDetail:
          'विभाग, स्थान और कर्मचारी को जिम्मेदारी सौंपने के लिए Custody टैब खोलें। टैक्स चालान, कैलिब्रेशन प्रमाणपत्र या वारंटी कार्ड अपलोड करने के लिए किसी भी संपत्ति का विवरण (Detail) खोलें।',
      },
      {
        enTitle: 'QR Code Sticker & Instant Lookup',
        hiTitle: 'क्यूआर (QR) कोड और त्वरित जाँच',
        enDetail:
          'Each asset generates a unique QR code in its detail modal. Use the QR Scanner / Lookup tab and scan or enter the Asset Code, UID, or Serial Number to view current status and outward/inward history.',
        hiDetail:
          'प्रत्येक संपत्ति के लिए एक विशिष्ट QR कोड बनता है। QR Scanner / Lookup टैब में QR कोड स्कैन करके या सीरियल/संपत्ति कोड डालकर तुरंत वर्तमान स्थिति और आवाजाही इतिहास देखें।',
      },
    ],
  },
  {
    id: 'outward-gate-pass',
    number: '05',
    tabTarget: 'outward',
    perm: ['outward', 'view'],
    enTitle: 'Outward Gate Pass & Biomedical Repair Dispatch Flow',
    hiTitle: 'बाह्य गेट पास (Outward Gate Pass) और मरम्मत प्रेषण प्रक्रिया',
    enSummary:
      'Complete end-to-end procedure for sending medical, IT, or facility equipment outside hospital premises for repair, AMC service, calibration, or warranty claim.',
    hiSummary:
      'मरम्मत, AMC सर्विस, कैलिब्रेशन या वारंटी क्लेम के लिए मेडिकल, आईटी या अन्य उपकरणों को अस्पताल परिसर से बाहर भेजने की संपूर्ण चरणबद्ध प्रक्रिया।',
    enRoles: 'Biomedical, IT, Maintenance, Department Users, HOD, Security',
    hiRoles: 'बायोमेडिकल, आईटी, मेंटेनेंस, विभागीय उपयोगकर्ता, HOD, सुरक्षा',
    steps: [
      {
        enTitle: 'Step 1: Raise Outward Gate Pass Request',
        hiTitle: 'चरण 1: बाह्य गेट पास अनुरोध बनाएँ',
        enDetail:
          'Open Outward Gate Pass -> click New Outward Gate Pass. Select Requesting Department, Vendor/Destination, Outward Purpose (e.g., Repair, Calibration, AMC Service), Expected Return Date, and add one or more assets with exact quantities and condition before dispatch.',
        hiDetail:
          'Outward Gate Pass -> New Outward Gate Pass पर क्लिक करें। अनुरोधकर्ता विभाग, वेंडर/गंतव्य, उद्देश्य (जैसे Repair, Calibration, AMC Service), संभावित वापसी तिथि चुनें और बाहर भेजे जाने वाले उपकरण व मात्रा जोड़ें।',
      },
      {
        enTitle: 'Step 2: Sequential Multi-Level Approvals',
        hiTitle: 'चरण 2: बहु-स्तरीय क्रमिक अनुमोदन',
        enDetail:
          'Upon submission, the active Workflow Master assigns approval steps (default Outward chain: 1. Department HOD -> 2. Biomedical Department -> 3. Administration Department -> 4. Security Supervisor -> 5. Security Gate Operator). Self-approval is strictly blocked.',
        hiDetail:
          'अनुरोध जमा करते ही सक्रिय वर्कफ़्लो के अनुसार अनुमोदन चरण तय होते हैं (मानक क्रम: 1. Department HOD -> 2. Biomedical Department -> 3. Administration Department -> 4. Security Supervisor -> 5. Security Gate Operator)। स्वयं का अनुरोध स्वयं अनुमोदित करना प्रतिबंधित है।',
      },
      {
        enTitle: 'Step 3: Security Gate Verification & Physical Exit',
        hiTitle: 'चरण 3: सुरक्षा द्वार सत्यापन और वास्तविक निकासी',
        enDetail:
          'Only after final approval can the Security Gate Operator verify Vehicle Number and Driver details in Security Gate -> Verify & Dispatch. On dispatch, asset status automatically becomes Outside Hospital (OUT), and PDF Gate Pass can be printed.',
        hiDetail:
          'अंतिम अनुमोदन मिलने के बाद ही Security Gate Operator सुरक्षा द्वार मॉड्यूल में वाहन नंबर व ड्राइवर विवरण सत्यापित कर उपकरण बाहर जाने देते हैं। इसके बाद संपत्ति की स्थिति स्वतः "Outside Hospital" हो जाती है और PDF पास प्रिंट किया जा सकता है।',
      },
    ],
    enNote:
      'Unapproved or In-Review passes remain exit-locked at Security Gate and cannot be dispatched.',
    hiNote:
      'अनुमोदन पूर्ण होने से पहले किसी भी बाह्य गेट पास को सुरक्षा द्वार से बाहर भेजने की अनुमति नहीं होती।',
  },
  {
    id: 'inward-partial-return',
    number: '06',
    tabTarget: 'inward',
    perm: ['inward', 'view'],
    enTitle: 'Inward Gate Pass & Partial Return Reconciliation',
    hiTitle: 'आवक गेट पास (Inward Gate Pass) और आंशिक वापसी मिलान',
    enSummary:
      'Record new equipment deliveries from vendors or receive full/partial lots returning against an active Outward Gate Pass with accepted and rejected quantity accounting.',
    hiSummary:
      'वेंडर से नई खरीद की आवक दर्ज करें या बाहर भेजे गए उपकरणों की आंशिक अथवा पूर्ण वापसी को स्वीकृत (Accepted) व अस्वीकृत (Rejected) मात्रा के साथ मिलान करें।',
    enRoles: 'Purchase, Biomedical, IT, Department HOD, Security',
    hiRoles: 'परचेज, बायोमेडिकल, आईटी, विभाग प्रमुख, सुरक्षा',
    steps: [
      {
        enTitle: 'New Purchase or Vendor Delivery Entry',
        hiTitle: 'नई खरीद या वेंडर डिलीवरी प्रविष्टि',
        enDetail:
          'Go to Inward Gate Pass -> New Inward Gate Pass, select Inward Type (e.g., New Purchase or Vendor Delivery), select Vendor, Receiving Department, Challan/Invoice No, and enter received items.',
        hiDetail:
          'Inward Gate Pass -> New Inward Gate Pass खोलें, आवक प्रकार (जैसे New Purchase या Vendor Delivery), वेंडर, प्राप्तकर्ता विभाग और चालान/बिल नंबर भरकर प्राप्त सामग्री दर्ज करें।',
      },
      {
        enTitle: 'Receive Return Lot Against Outward Gate Pass',
        hiTitle: 'बाह्य पास के विरुद्ध वापसी (Receive Lot) दर्ज करें',
        enDetail:
          'From Outward Gate Pass or Asset Return Tracker, click Receive Lot (or select Link Outward Pass inside New Inward Gate Pass). Pending items load automatically with remaining balance.',
        hiDetail:
          'Outward Gate Pass या Asset Return Tracker में "Receive Lot" पर क्लिक करें (या New Inward Gate Pass में संबंधित Outward Pass चुनें)। बची हुई शेष मात्रा स्वतः लोड हो जाएगी।',
      },
      {
        enTitle: 'Reconciliation Quantity Rule (Important)',
        hiTitle: 'मात्रा मिलान नियम (महत्वपूर्ण)',
        enDetail:
          'For each item, Accepted Qty + Rejected Qty must NOT exceed Received Qty, and Received Qty cannot exceed Pending Balance. Example: if 2 units return out of 2 pending and both are OK, set Received = 2, Accepted = 2, Rejected = 0. When all units are accepted, status updates to Fully Returned and assets return to Active.',
        hiDetail:
          'प्रत्येक आइटम के लिए "Accepted Qty + Rejected Qty" कभी भी "Received Qty" से अधिक नहीं होनी चाहिए, और प्राप्त मात्रा शेष बकाया से अधिक नहीं हो सकती। उदाहरण: यदि 2 में से 2 उपकरण सही लौटे हैं, तो Received = 2, Accepted = 2 और Rejected = 0 दर्ज करें।',
      },
    ],
  },
  {
    id: 'return-tracker',
    number: '07',
    tabTarget: 'returns',
    perm: ['returns', 'view'],
    enTitle: 'Asset Return Tracker & Overdue Monitoring',
    hiTitle: 'संपत्ति वापसी ट्रैकर और विलंब निगरानी',
    enSummary:
      'Track every dispatched returnable item across vendors, view days outstanding, identify overdue equipment, and initiate partial lot receipts.',
    hiSummary:
      'वेंडर के पास भेजे गए सभी वापस आने योग्य उपकरणों की स्थिति, बकाया दिन और समय-सीमा से अधिक विलंब (Overdue) की स्थिति एक ही तालिका में देखें।',
    enRoles: 'Biomedical, IT, Administration, HOD, Auditor',
    hiRoles: 'बायोमेडिकल, आईटी, प्रशासन, विभाग प्रमुख, ऑडिटर',
    steps: [
      {
        enTitle: 'Interpret Tracker Status Labels',
        hiTitle: 'ट्रैकर स्थिति संकेत समझें',
        enDetail:
          'Returned (Green) means 100% received back; Partially Returned (Blue) shows remaining pending balance; Outward / Active (Amber) is within return date; Overdue (Red) means Expected Return Date has passed with pending balance.',
        hiDetail:
          'Returned (हरा): शत-प्रतिशत वापसी पूर्ण; Partially Returned (नीला): आंशिक वापसी हुई व शेष बकाया है; Outward (पीला): नियत तिथि के भीतर; Overdue (लाल): वापसी तिथि निकल चुकी है और उपकरण अभी भी बाहर है।',
      },
      {
        enTitle: 'Receive Remaining Balance Directly',
        hiTitle: 'बकाया उपकरण सीधे प्राप्त करें',
        enDetail:
          'Click Receive Lot on any row with pending quantity to launch the pre-filled Inward Reconciliation modal for the remaining items.',
        hiDetail:
          'जिस पंक्ति में बकाया मात्रा है, उसके सामने "Receive Lot" दबाकर शेष उपकरणों का आवक मिलान सीधे पूरा करें।',
      },
    ],
  },
  {
    id: 'approvals-workflows',
    number: '08',
    tabTarget: 'approvals',
    perm: ['approvals', 'view'],
    enTitle: 'Approval Management & Workflow Master Setup',
    hiTitle: 'अनुमोदन प्रबंधन और वर्कफ़्लो मास्टर कॉन्फ़िगरेशन',
    enSummary:
      'Review pending requests in sequence, enforce maker-checker compliance, and configure department- or category-specific approval workflows.',
    hiSummary:
      'क्रमबद्ध अनुमोदन कतार में लंबित अनुरोधों को स्वीकृत/अस्वीकृत करें तथा विभाग या संपत्ति श्रेणी के अनुसार कस्टम अनुमोदन वर्कफ़्लो बनाएँ व संपादित करें।',
    enRoles: 'Department HOD, Biomedical, Administration, Security Supervisor, Super Admin',
    hiRoles: 'विभाग प्रमुख (HOD), बायोमेडिकल, प्रशासन, सुरक्षा पर्यवेक्षक, सुपर एडमिन',
    steps: [
      {
        enTitle: 'Process Pending Approval Queue',
        hiTitle: 'लंबित अनुमोदन कतार पर निर्णय लें',
        enDetail:
          'Open Approval Management -> Pending Queue. Verify the active step role, enter optional remarks, and click Approve Step, Send Back (for correction), or Reject. All decisions are recorded with timestamp and approver name in Approval History.',
        hiDetail:
          'Approval Management -> Pending Queue खोलें। सक्रिय चरण (Step) की जाँच करें, आवश्यकतानुसार टिप्पणी लिखें और Approve Step, Send Back (सुधार हेतु वापस) या Reject चुनें। हर निर्णय Approval History में दर्ज होता है।',
      },
      {
        enTitle: 'Define or Edit Custom Workflows (Workflow Master)',
        hiTitle: 'नया वर्कफ़्लो बनाना या संपादित करना (Workflow Master)',
        enDetail:
          'Users with Master Configuration permission can open Approval Management -> Workflow Master. Click Add Workflow (or Edit on an existing one), set Workflow Name, Movement Type (Outward / Inward / Transfer / Repair), optional Target Department and Asset Category scope, add Sequential Approval Levels, reorder with arrows, and Save.',
        hiDetail:
          'मास्टर कॉन्फ़िगरेशन अधिकार वाले उपयोगकर्ता Workflow Master टैब में जाकर Add Workflow या Edit पर क्लिक कर सकते हैं। वहाँ वर्कफ़्लो नाम, प्रकार (Outward / Inward / Transfer / Repair), विभाग व श्रेणी का दायरा चुनें, क्रमवार अनुमोदक भूमिकाएँ जोड़ें और सहेजें।',
      },
      {
        enTitle: 'How Workflow Mapping Works Automatically',
        hiTitle: 'नया वर्कफ़्लो स्वतः कैसे लागू (Map) होता है',
        enDetail:
          'No separate mapping screen is required: when an Outward Gate Pass is submitted, HAM-GPMS automatically selects the most specific Active workflow matching Movement Type + Requesting Department + Asset Category (or falls back to the All-Department active workflow). Deactivate old workflows if replacing a default chain.',
        hiDetail:
          'अलग से मैपिंग की आवश्यकता नहीं है: जब कोई बाह्य गेट पास बनता है, तो प्रणाली स्वतः Movement Type + विभाग + श्रेणी से मेल खाने वाले सबसे सटीक सक्रिय वर्कफ़्लो को लागू करती है। पुराना नियम बदलने पर उसे Deactivate कर दें।',
      },
    ],
  },
  {
    id: 'security-gate',
    number: '09',
    tabTarget: 'security_gate',
    perm: ['security_gate', 'view'],
    enTitle: 'Security Gate Control & Physical Verification',
    hiTitle: 'सुरक्षा द्वार नियंत्रण और भौतिक सत्यापन',
    enSummary:
      'Mandatory final physical checkpoint for all outward dispatches ensuring zero unauthorized movement of hospital property.',
    hiSummary:
      'अस्पताल संपत्ति की अनधिकृत निकासी रोकने हेतु सभी बाह्य गेट पास के लिए अनिवार्य अंतिम भौतिक सुरक्षा जांच बिंदु।',
    enRoles: 'Security Gate Operator, Security Supervisor',
    hiRoles: 'सिक्योरिटी गेट ऑपरेटर, सिक्योरिटी सुपरवाइजर',
    steps: [
      {
        enTitle: 'Check Approved Passes Ready for Dispatch',
        hiTitle: 'प्रेषण के लिए तैयार स्वीकृत पास देखें',
        enDetail:
          'In Security Gate, view the top table "Approved Outward Passes Ready for Dispatch". Passes still awaiting approvals appear in the "Exit Locked" list below and cannot be released.',
        hiDetail:
          'Security Gate में ऊपर "Approved Outward Passes Ready for Dispatch" तालिका देखें। जिन पास का अनुमोदन बाकी है वे नीचे "Exit Locked" सूची में रहते हैं और बाहर नहीं भेजे जा सकते।',
      },
      {
        enTitle: 'Verify Physical Count & Vehicle Details',
        hiTitle: 'भौतिक संख्या और वाहन विवरण सत्यापित करें',
        enDetail:
          'Match physical items leaving the gate against the locked Approved Qty, click Verify & Dispatch, enter Vehicle Number, Driver Name, Driver Mobile, and Security Remarks, then click Confirm Physical Dispatch.',
        hiDetail:
          'गेट से बाहर जा रहे उपकरणों की संख्या लॉक की गई अनुमोदित मात्रा से मिलाएँ, "Verify & Dispatch" दबाएँ, वाहन नंबर, ड्राइवर का नाम, मोबाइल व टिप्पणी भरकर "Confirm Physical Dispatch" पर क्लिक करें।',
      },
    ],
  },
  {
    id: 'repairs-transfers',
    number: '10',
    tabTarget: 'repairs',
    perm: ['repairs', 'view'],
    enTitle: 'Repair / AMC Tickets & Inter-Department Transfers',
    hiTitle: 'मरम्मत / एएमसी टिकट और अंतर-विभागीय स्थानांतरण',
    enSummary:
      'Log internal or external breakdown tickets with quotation tracking, and execute controlled asset transfers between hospital departments.',
    hiSummary:
      'कोटेशन और खर्च के साथ मरम्मत अनुरोध दर्ज करें तथा अस्पताल के विभिन्न विभागों के बीच नियंत्रित संपत्ति स्थानांतरण (Asset Transfer) पूरा करें।',
    enRoles: 'Biomedical, IT, Maintenance, Department Users, HOD',
    hiRoles: 'बायोमेडिकल, आईटी, मेंटेनेंस, विभागीय उपयोगकर्ता, HOD',
    steps: [
      {
        enTitle: 'Log & Close Repair Requests',
        hiTitle: 'मरम्मत अनुरोध दर्ज और पूर्ण करना',
        enDetail:
          'In Repair Management, click Log Repair Request, pick the Asset, Vendor, Issue Description, Quotation No, and Estimated Cost. The asset status changes to Under Repair. Updating status to Completed restores the asset to Active.',
        hiDetail:
          'Repair Management में "Log Repair Request" दबाकर संपत्ति, वेंडर, समस्या, कोटेशन नंबर व अनुमानित खर्च दर्ज करें। मरम्मत स्थिति "Completed" करते ही संपत्ति पुनः "Active" हो जाती है।',
      },
      {
        enTitle: '3-Step Inter-Department Asset Transfer',
        hiTitle: '3-चरणीय अंतर-विभागीय स्थानांतरण',
        enDetail:
          'Open Asset Transfer -> Request Transfer, choose asset(s), destination department/location, and reason. After HOD/Admin Approval, the receiving department clicks Acknowledge Receipt to update the asset department & location permanently.',
        hiDetail:
          'Asset Transfer -> Request Transfer में जाकर संपत्ति, गंतव्य विभाग/स्थान और कारण चुनें। अनुमोदन के बाद प्राप्तकर्ता विभाग के "Acknowledge Receipt" करते ही संपत्ति का विभाग व स्थान स्वतः अपडेट हो जाता है।',
      },
    ],
  },
  {
    id: 'masters-reports-ai',
    number: '11',
    tabTarget: 'reports',
    perm: ['reports', 'view'],
    enTitle: 'Masters, User Matrix, 26 Reports, Audit Trail & Live Translation',
    hiTitle: 'मास्टर डेटा, 26 रिपोर्ट्स, ऑडिट ट्रेल और लाइव अनुवाद',
    enSummary:
      'Maintain hospital master tables and role permissions, generate compliance reports in Excel/CSV/PDF, review immutable audit logs, and communicate across languages at the gate.',
    hiSummary:
      'अस्पताल के मास्टर डेटा व भूमिका अनुमतियाँ संभालें, Excel/CSV/PDF में 26 रिपोर्ट्स डाउनलोड करें, ऑडिट ट्रेल देखें और लाइव अनुवाद टूल से बहुभाषी संवाद करें।',
    enRoles: 'Super Admin, Hospital Admin, Accounts, Auditor, All Staff (Live Translation)',
    hiRoles: 'सुपर एडमिन, अस्पताल एडमिन, अकाउंट्स, ऑडिटर, सभी स्टाफ (लाइव अनुवाद)',
    steps: [
      {
        enTitle: 'Run & Export 26 Institutional Reports',
        hiTitle: '26 संस्थागत रिपोर्ट्स देखें और निर्यात करें',
        enDetail:
          'Open Reports, select any report (Asset Registers, Pending/Overdue Returns, Vendor Outstanding, Repair Cost Analysis, AMC/Warranty Expiry, User Activity Audit), filter by dates/department/vendor, and export to Excel, CSV, or PDF.',
        hiDetail:
          'Reports मॉड्यूल से कोई भी रिपोर्ट चुनें (संपत्ति रजिस्टर, लंबित/विलंबित वापसी, वेंडर बकाया, मरम्मत खर्च, AMC/वारंटी समाप्ति, ऑडिट), दिनांक/विभाग/वेंडर फ़िल्टर लगाएँ और Excel, CSV या PDF में डाउनलोड करें।',
      },
      {
        enTitle: 'Manage Masters, Users & System Settings',
        hiTitle: 'मास्टर डेटा, उपयोगकर्ता प्रबंधन और सिस्टम सेटिंग्स',
        enDetail:
          'Administrators manage 22+ master tables (Departments, Vendors, Locations, Categories, Purposes) in Master Management, configure role checkboxes in User Management -> Roles & Permissions, and update Financial Year & Pass Prefixes in System Settings.',
        hiDetail:
          'एडमिन Master Management से 22+ मास्टर तालिकाएँ (विभाग, वेंडर, स्थान, श्रेणी आदि), User Management से उपयोगकर्ता व भूमिका अनुमतियाँ, तथा System Settings से वित्तीय वर्ष और पास प्रीफिक्स अपडेट कर सकते हैं।',
      },
      {
        enTitle: 'Use Live Translation for Vendor & Gate Communication',
        hiTitle: 'वेंडर व गेट संवाद के लिए लाइव अनुवाद (Live Translation)',
        enDetail:
          'Open Live Translation in the sidebar to speak or type phrases (e.g., gate pass instructions or partial return remarks) and get real-time voice/text translation across English, Hindi, Gujarati, Marathi, and 70+ languages.',
        hiDetail:
          'साइडबार में Live Translation खोलकर आप बोलकर या लिखकर अंग्रेजी, हिन्दी, गुजराती, मराठी व 70+ भाषाओं में तुरंत अनुवाद और आवाज़ प्लेबैक प्राप्त कर सकते हैं।',
      },
    ],
  },
];

export function UserManualView({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const { settings, hasPermission } = useAuth();
  const [lang, setLang] = useState<ManualLang>('bilingual');
  const [search, setSearch] = useState('');
  const [selectedChapterId, setSelectedChapterId] = useState<string>('all');

  const filteredChapters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return MANUAL_CHAPTERS.filter((ch) => {
      if (!q) return true;
      const haystack = [
        ch.number,
        ch.enTitle,
        ch.hiTitle,
        ch.enSummary,
        ch.hiSummary,
        ch.enRoles,
        ch.hiRoles,
        ch.enNote || '',
        ch.hiNote || '',
        ...ch.steps.flatMap((s) => [s.enTitle, s.hiTitle, s.enDetail, s.hiDetail]),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [search]);

  const visibleChapters = useMemo(() => {
    if (selectedChapterId === 'all') return filteredChapters;
    return filteredChapters.filter((ch) => ch.id === selectedChapterId);
  }, [filteredChapters, selectedChapterId]);

  const showEn = lang === 'en' || lang === 'bilingual';
  const showHi = lang === 'hi' || lang === 'bilingual';

  return (
    <div className="space-y-5">
      {/* Print Header */}
      <div className="hidden print:flex items-center justify-between border-b border-slate-300 pb-4 mb-4">
        <div className="flex items-center gap-3">
          <img
            src={HOSPITAL_LOGO}
            alt="Haria L G Rotary Hospital"
            className="w-12 h-10 object-contain"
          />
          <div>
            <h1 className="text-lg font-bold text-[#0F2342]">
              {settings.hospital_name || 'Haria L G Rotary Hospital'}
            </h1>
            <p className="text-xs text-slate-600">
              HAM-GPMS End-User Manual · उपयोगकर्ता मार्गदर्शिका (English &amp; हिन्दी)
            </p>
          </div>
        </div>
        <div className="text-right text-xs text-slate-500 font-mono tabular-nums">
          FY {settings.financial_year || '2026-27'}
        </div>
      </div>

      {/* Page Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342] tracking-tight">
            End-User Operations Manual · उपयोगकर्ता पुस्तिका
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Step-by-step SOPs in English and Hindi for {settings.hospital_name || 'Haria L G Rotary Hospital'} ·{' '}
            <span className="tabular-nums">{MANUAL_CHAPTERS.length} Chapters</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg" role="group" aria-label="Manual Language">
            {(
              [
                ['bilingual', 'Bilingual (EN + हिं)'],
                ['en', 'English'],
                ['hi', 'हिन्दी'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLang(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  lang === key ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600 hover:text-[#0F2342]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" /> Print / Save PDF
          </button>
        </div>
      </div>

      {/* Main Split Layout: Chapter Index + Manual Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Chapter Index & Search */}
        <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-slate-200 rounded-lg p-4 space-y-3 no-print lg:sticky lg:top-4">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setSelectedChapterId('all');
              }}
              placeholder="Search English or हिन्दी..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-[#F4F6F9] border border-slate-200 rounded-lg focus:outline-none focus:border-[#0D9488] focus:bg-white"
            />
          </div>

          <div className="pt-1 border-t border-slate-100 space-y-0.5 max-h-[68vh] overflow-y-auto">
            <button
              type="button"
              onClick={() => setSelectedChapterId('all')}
              className={`w-full text-left px-3 py-2 rounded-md text-xs font-semibold flex items-center justify-between transition-colors ${
                selectedChapterId === 'all'
                  ? 'bg-[#0F2342] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>All Chapters · सभी अध्याय</span>
              <span className="font-mono tabular-nums text-[11px] opacity-80">{filteredChapters.length}</span>
            </button>

            {filteredChapters.map((ch) => {
              const active = selectedChapterId === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setSelectedChapterId(ch.id)}
                  className={`w-full text-left px-3 py-2 rounded-md text-xs transition-colors ${
                    active ? 'bg-[#0D9488]/10 text-[#0F2342] font-semibold' : 'text-slate-600 hover:bg-slate-50 hover:text-[#0F2342]'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <span className="font-mono tabular-nums text-[11px] font-bold text-[#0D9488] shrink-0 mt-0.5">
                      {ch.number}.
                    </span>
                    <div className="min-w-0">
                      {showEn && <div className="leading-snug">{ch.enTitle}</div>}
                      {showHi && (
                        <div className={`${showEn ? 'text-[11px] text-slate-500 mt-0.5' : 'leading-snug'}`}>
                          {ch.hiTitle}
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Manual Chapters Content */}
        <div className="lg:col-span-8 xl:col-span-9 space-y-5">
          {visibleChapters.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
              <BookOpen className="w-7 h-7 text-slate-300 mx-auto" />
              <div className="text-sm font-semibold text-[#0F2342]">No matching manual sections found</div>
              <p className="text-xs text-slate-500">
                Try another English or Hindi keyword (for example: Outward, Inward, Repair, मरम्मत, सुरक्षा).
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSelectedChapterId('all');
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] rounded-lg"
              >
                Reset Search
              </button>
            </div>
          ) : (
            visibleChapters.map((ch) => {
              const canOpenTarget = ch.tabTarget && (!ch.perm || hasPermission(ch.perm[0], ch.perm[1]));
              return (
                <section
                  key={ch.id}
                  className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-4 break-inside-avoid"
                >
                  {/* Chapter Header */}
                  <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
                    <div className="space-y-1 max-w-3xl">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono tabular-nums font-bold text-[#0D9488]">Chapter {ch.number}</span>
                        <span aria-hidden="true">·</span>
                        <span>{showEn ? ch.enRoles : ch.hiRoles}</span>
                        {lang === 'bilingual' && (
                          <>
                            <span aria-hidden="true">/</span>
                            <span>{ch.hiRoles}</span>
                          </>
                        )}
                      </div>

                      {showEn && (
                        <h3 className="text-lg font-bold text-[#0F2342] leading-snug">{ch.enTitle}</h3>
                      )}
                      {showHi && (
                        <h4 className={`${showEn ? 'text-sm font-semibold text-[#0D9488]' : 'text-lg font-bold text-[#0F2342]'} leading-snug`}>
                          {ch.hiTitle}
                        </h4>
                      )}
                    </div>

                    {canOpenTarget && ch.tabTarget && (
                      <button
                        type="button"
                        onClick={() => onNavigate(ch.tabTarget!)}
                        className="px-3.5 py-2 text-xs font-semibold text-[#0F2342] border border-slate-200 hover:border-[#0D9488] hover:text-[#0D9488] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 no-print transition-colors"
                      >
                        Open Module <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Chapter Overview */}
                  <div
                    className={`grid gap-4 text-[13px] leading-relaxed ${
                      lang === 'bilingual' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                    }`}
                  >
                    {showEn && <p className="text-slate-700">{ch.enSummary}</p>}
                    {showHi && <p className="text-slate-700">{ch.hiSummary}</p>}
                  </div>

                  {/* Step-by-step Instructions */}
                  <div className="divide-y divide-slate-100 border-t border-slate-100">
                    {ch.steps.map((step, idx) => (
                      <div key={idx} className="py-4 first:pt-4 last:pb-1 space-y-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="font-mono tabular-nums text-xs font-bold text-[#0D9488]">
                            {ch.number}.{idx + 1}
                          </span>
                          {showEn && (
                            <span className="text-sm font-semibold text-[#0F2342]">{step.enTitle}</span>
                          )}
                          {lang === 'bilingual' && (
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                          )}
                          {showHi && (
                            <span className={`${showEn ? 'text-xs font-semibold text-[#0D9488]' : 'text-sm font-semibold text-[#0F2342]'}`}>
                              {step.hiTitle}
                            </span>
                          )}
                        </div>

                        <div
                          className={`grid gap-4 text-xs leading-relaxed ${
                            lang === 'bilingual' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                          }`}
                        >
                          {showEn && <p className="text-slate-600">{step.enDetail}</p>}
                          {showHi && <p className="text-slate-600">{step.hiDetail}</p>}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Important Compliance / Operational Note */}
                  {(ch.enNote || ch.hiNote) && (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1">
                      <div className="font-semibold text-[#0F2342]">
                        {lang === 'hi' ? 'महत्वपूर्ण नियम:' : lang === 'en' ? 'Operational Rule:' : 'Operational Rule · महत्वपूर्ण नियम:'}
                      </div>
                      <div
                        className={`grid gap-3 ${
                          lang === 'bilingual' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                        }`}
                      >
                        {showEn && ch.enNote && <p className="text-slate-600">{ch.enNote}</p>}
                        {showHi && ch.hiNote && <p className="text-slate-600">{ch.hiNote}</p>}
                      </div>
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
