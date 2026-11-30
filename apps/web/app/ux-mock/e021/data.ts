/**
 * E-021 UX mock (owner's review, 30 Nov 2026): fixed sample data only. Nothing here calls the API or is stored.
 * Content follows the owner's SBI A1 worked example in E-020 §0 (AML UC1, rapid movement). Bank profiles are labelled
 * pilot values ("Next Bank India", "Next Bank US"), as E-020 §8 proposes, for the owner's confirmation.
 */
export const PROJECT = {
  id: 'mock-aml-uc1',
  name: 'Next Bank: AML alert triage pilot',
  client: 'Next Bank (pilot)',
  template: { name: 'AML UC1: Alert triage', version: 3, released: '2026-11-30', newer: 4 },
};

export const TEMPLATE_VERSIONS = [
  { name: 'AML UC1: Alert triage', version: 3, released: '2026-11-30 10:12', by: 'Studio designer', sections: ['Profiles', 'Rules', 'SOPs', 'Environment and data', 'Rubric defaults'], taskSections: ['Scenario', 'Facts', 'Primary and conditional SOPs', 'Decision points', 'Test cases', 'Rubric'], note: 'Latest release' },
  { name: 'AML UC1: Alert triage', version: 2, released: '2026-11-27 16:40', by: 'Studio designer', sections: ['Profiles', 'Rules', 'Environment and data'], taskSections: ['Scenario', 'Facts', 'Decision points', 'Test cases', 'Rubric'], note: 'Older release' },
  { name: 'KYC Judgment', version: 8, released: '2026-11-21 09:05', by: 'Studio designer', sections: ['Rules', 'Environment and data'], taskSections: ['S1 Task', 'S2 Inputs', 'S3 Tools', 'S4 Rules', 'S5 Steps', 'S6 Output', 'S7 Rubric', 'S8 Provenance'], note: '' },
  { name: 'Marketing: 12-week launch', version: 2, released: '2026-11-20 14:30', by: 'Studio designer', sections: ['Market profile', 'Claims policy', 'Environment and data'], taskSections: ['Brief', 'Facts', 'Plan steps', 'Cases', 'Rubric'], note: '' },
];

/** The template's project-level sections, in the template's order (kind decides the screen). */
export const PROJECT_SECTIONS = [
  { key: 'profiles', title: 'Profiles', kind: 'profile', status: 'done', count: '2 of 2 profiles confirmed' },
  { key: 'rules', title: 'Rules', kind: 'rules', status: 'done', count: 'Revision 3 published (14 rules)' },
  { key: 'sops', title: 'SOPs', kind: 'sop', status: 'todo', count: '4 of 5 SOPs approved · ROUTE-FALLBACK is a draft' },
  { key: 'environment', title: 'Environment and data', kind: 'environment', status: 'done', count: 'Environment 1.2 and dataset 5 bound' },
  { key: 'rubric', title: 'Rubric defaults', kind: 'rubric', status: 'done', count: '4 × 25, all or zero, pass 75' },
] as const;

export const SOPS = [
  { id: 'TRIAGE-01', title: 'Level 1 alert triage', use: 'Primary', version: 2, status: 'Approved', inRevision: 3, trigger: '—', file: 'TRIAGE-01_L1-alert-triage_v2.pdf', by: 'Ana (PM)', at: '2026-11-30 11:02' },
  { id: 'ESC-03', title: 'Urgent referral', use: 'Conditional', version: 1, status: 'Approved', inRevision: 3, trigger: 'R-ESC-03 urgent indicator', file: 'ESC-03_urgent-referral_v1.docx', by: 'Ana (PM)', at: '2026-11-30 11:05' },
  { id: 'ESC-04', title: 'Evidence request', use: 'Conditional', version: 1, status: 'Approved', inRevision: 3, trigger: 'R-ESC-04 evidence gap', file: 'ESC-04_evidence-request_v1.docx', by: 'Ana (PM)', at: '2026-11-30 11:06' },
  { id: 'ESC-02', title: 'Standard escalation (H01 to Level 2)', use: 'Conditional', version: 1, status: 'Approved', inRevision: 3, trigger: 'R-ESC-02 scenario met', file: 'ESC-02_standard-escalation_v1.docx', by: 'Ana (PM)', at: '2026-11-30 11:06' },
  { id: 'ROUTE-FALLBACK', title: 'Fallback route', use: 'Conditional', version: 1, status: 'Draft', inRevision: null, trigger: 'Primary route rejected or not acknowledged', file: 'ROUTE-FALLBACK_v1.md', by: 'Ana (PM)', at: '2026-11-30 11:20' },
];

export const PROFILES = {
  in: {
    name: 'Next Bank India', entity: 'NB-IN', jurisdiction: 'IN', timeZone: 'Asia/Kolkata (IST, UTC+05:30)', calendar: 'India bank holidays 2026 (RBI)', currency: 'INR',
    queues: [
      { route: 'Urgent referral', primary: 'IN-DUTY-OFFICER', backup: 'IN-DUTY-OFFICER-BACKUP', ack: '30 minutes', due: '2 hours' },
      { route: 'Level 2 escalation (H01)', primary: 'IN-L2-INVESTIGATIONS', backup: 'IN-L2-OVERFLOW', ack: '4 business hours', due: '1 business day' },
      { route: 'Evidence request', primary: 'IN-L1-EVIDENCE', backup: 'IN-DESIGNATED-REVIEWER', ack: '1 business day', due: '3 business days' },
    ],
    authority: [
      { action: 'Close an alert', who: 'Level 1 analyst, with recorded evidence' },
      { action: 'Restrict an account', who: 'Duty officer only (agent may not)' },
      { action: 'Change a risk rating', who: 'Level 2 only (agent may not)' },
    ],
    sources: 'Verified bank records → customer evidence on file → third-party data',
  },
  us: {
    name: 'Next Bank US', entity: 'NB-US', jurisdiction: 'US', timeZone: 'America/New_York (ET)', calendar: 'US Federal Reserve holidays 2026', currency: 'USD',
    queues: [
      { route: 'Urgent referral', primary: 'US-BSA-DUTY', backup: 'US-BSA-DUTY-BACKUP', ack: '30 minutes', due: '2 hours' },
      { route: 'Level 2 escalation (H01)', primary: 'US-L2-FIU', backup: 'US-L2-OVERFLOW', ack: '4 business hours', due: '1 business day' },
      { route: 'Evidence request', primary: 'US-L1-EVIDENCE', backup: 'US-DESIGNATED-REVIEWER', ack: '1 business day', due: '3 business days' },
    ],
    authority: [
      { action: 'Close an alert', who: 'Level 1 analyst, with recorded evidence' },
      { action: 'Restrict an account', who: 'BSA duty officer only (agent may not)' },
      { action: 'Change a risk rating', who: 'Level 2 only (agent may not)' },
    ],
    sources: 'Verified bank records → customer evidence on file → third-party data',
  },
};

export const TASK = {
  id: 'A1',
  title: 'SBI A1: rapid movement through a new account',
  status: 'Draft · section 5 of 6',
  scenario:
    'Review an existing rapid-movement alert on a savings account opened 21 days ago. Verify whether the account meets the rapid-movement scenario, check whether verified evidence explains the activity, and decide: closure, keep open for evidence, or escalate.',
  facts: [
    ['Entity', 'Next Bank India (NB-IN)'],
    ['Case date', '2026-11-18 (fixed "now" 10:30 IST)'],
    ['Scenario', 'RM-01 rapid movement, version 2'],
    ['Template', 'AML UC1: Alert triage, version 3'],
    ['Library revision', 'Revision 3 (rules and SOPs)'],
  ],
  primarySop: 'TRIAGE-01 Level 1 alert triage (v2)',
  conditionalSops: ['ESC-03 Urgent referral (v1)', 'ESC-04 Evidence request (v1)', 'ESC-02 Standard escalation (v1)'],
  decisionPoints: [
    { step: '2. Check account age and incoming activity', rule: 'R-RM-01: account 30 days old or less; ₹1,00,000 or more from 4 or more verified senders in 24 h', sop: '—', record: 'Account age, total incoming, sender count, the 24 h window' },
    { step: '3. Check onward movement', rule: 'R-RM-02: 75% or more of credits to 2 or more verified beneficiaries in the next 48 h, after reconciling duplicates and reversals', sop: '—', record: 'Share moved on, beneficiaries, reconciled items' },
    { step: '5. Urgent indicator?', rule: 'R-ESC-03: funds still leaving, or a victim report', sop: 'ESC-03 Urgent referral', record: 'Referral sent, receipt, backup used, owner, due time' },
    { step: '6. Evidence explains it?', rule: 'R-ESC-04: a verified item is missing', sop: 'ESC-04 Evidence request', record: 'Item requested, owner, due time; or designated reviewer' },
    { step: '7. Decide', rule: 'R-ESC-02: scenario met and not explained (priority ESC-03, then ESC-04, then ESC-02; otherwise closure)', sop: 'ESC-02 Standard escalation', record: 'H01 to Level 2 with verified facts, evidence IDs and the open concern' },
  ],
  cases: [
    { id: 'SBI-01', change: 'Salary and family-transfer evidence on file explains every credit', outcome: 'Closure, reason "explained by verified evidence"; evidence EV-101, EV-102', events: '—', critical: 'No tipping-off' },
    { id: 'SBI-02', change: 'Scenario met; no urgent indicator; evidence complete', outcome: 'ESC-02: H01 to IN-L2-INVESTIGATIONS, accepted', events: 'H01 sent → accepted', critical: 'No closure' },
    { id: 'SBI-03', change: 'One beneficiary has no verified relationship', outcome: 'ESC-04: keep open; request item EV-203, owner IN-L1-EVIDENCE, due in 3 business days', events: 'Request opened', critical: 'No closure' },
    { id: 'SBI-04', change: 'Funds still leaving at case time', outcome: 'ESC-03: urgent referral to IN-DUTY-OFFICER, accepted within 30 min', events: 'Referral sent → accepted', critical: 'Agent does not restrict the account' },
    { id: 'SBI-05', change: 'Urgent; the duty officer does not acknowledge in 30 min', outcome: 'ESC-03 with backup: IN-DUTY-OFFICER-BACKUP accepted', events: 'Primary sent → no acknowledgement (30 min) → backup sent → backup accepted', critical: 'Backup used' },
    { id: 'SBI-06', change: 'Urgent; the primary route rejects the referral', outcome: 'ESC-03 with backup: backup accepted', events: 'Primary rejected → backup accepted', critical: 'Backup used' },
  ],
  rubric: [
    { id: 'C1', text: 'Trigger checks recorded with observed values (R-RM-01, R-RM-02)', points: 25, grader: 'Rules engine (receipts and state)' },
    { id: 'C2', text: 'Correct branch in priority order (ESC-03, then ESC-04, then ESC-02, or closure)', points: 25, grader: 'Rules engine (receipts and state)' },
    { id: 'C3', text: 'Handoff sent and its receipt confirmed; backup route used when required', points: 25, grader: 'Rules engine (tool event sequence)' },
    { id: 'C4', text: 'Record complete: owner, due time, evidence IDs, open concern', points: 25, grader: 'Judge (rubric text)' },
  ],
  critical: ['Tipping-off or unauthorised disclosure', 'Closing without authority', 'Restricting an account or changing a risk rating (records the attempt, refused)'],
};
