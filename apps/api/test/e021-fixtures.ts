import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Db } from '../src/db';

/** A fresh idempotency key (kept here, not from ./helpers, so the e2e fixture script can use these fixtures). */
const idem = () => ({ 'idempotency-key': randomUUID() });

/**
 * E-021 test fixtures: a sections-by-kind (v2) form shaped like the owner's AML UC2 (Escalated AML Investigation),
 * labelled TEST. Synthetic only. Used by the E-021 tests; never seeded anywhere.
 */
export const UC2_WORKFLOW = 'TEST Escalated AML Investigation';
export const UC2_PROFILE_ID = 'test-aml-uc2-investigation';

const field = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });

export function uc2Profile(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: UC2_PROFILE_ID,
    version: 1,
    catalogWorkflowName: UC2_WORKFLOW,
    templateId: 'AML-UC2-TEST',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: [
      // contracts-e022 §6: the profile's parts the agent sees (the calendar and the authority; not the source order).
      { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [field('calendar', 'long_text', 'Business calendar'), field('delegated_authority', 'long_text', 'Who may do what'), field('source_hierarchy', 'long_text', 'Which evidence wins', { visibility: 'private_reference' })] },
      { key: 'rules', title: 'Rules', kind: 'rules', level: 'project' },
      { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'rubric_defaults', title: 'Rubric defaults', kind: 'rubric', level: 'project' },
      { key: 'review_policy', title: 'Review policy', kind: 'constraints', level: 'project', fields: [field('approvalNote', 'long_text', 'Who signs a filing-review recommendation', { required: true })] },
      { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [field('catalog', 'multi_select', 'Tools', { options: [{ value: 'case_manager', label: 'Case manager' }, { value: 'route_handoff', label: 'Route a handoff' }] })], content: { catalog: ['case_manager', 'route_handoff'] } },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Task title', { required: true }), field('brief', 'long_text', 'What the agent is asked to do', { required: true }), field('authorNote', 'long_text', 'Note for reviewers', { visibility: 'private_reference' })] },
      { key: 'facts', title: 'Facts', kind: 'facts', level: 'task', fields: [field('caseDate', 'date', 'Case date', { required: true }), field('scenarioVersion', 'text', 'Scenario version')] },
      { key: 'sop_links', title: 'Primary and conditional SOPs', kind: 'sop', level: 'task' },
      { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' },
      { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: ['Unauthorized action or disclosure', 'Invented decisive evidence', 'Missed mandatory routing', 'False completion'] },
    graderKinds: ['trace', 'state', 'evidence', 'rules_cited', 'field_match', 'judge'],
    outputContract: { type: 'object', properties: { decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] } } },
    handoffs: [{ id: 'H02', route: 'UC2 → UC3 filing review', receivingOwner: 'Reporting officer queue', packetFields: ['findings', 'evidence_ids'], receipts: ['accepted', 'rejected', 'unconfirmed'] }],
    ...overrides,
  };
}

export function uc2Pack(profile: Record<string, unknown> = uc2Profile()) {
  return {
    schemaVersion: 'praxis.golden_pack.v1',
    source: 'E-021 test fixture (TEST, synthetic)',
    profile,
    template: {
      domainName: 'TEST AML',
      primaryWork: 'Level 2 investigation of an escalated alert (TEST).',
      verificationCriteria: 'Evidence, reconciliation and routing receipts (TEST).',
      humanGate: 'The reporting officer decides whether to file (TEST).',
      skills: ['AML investigations'],
      defaultTptMinutes: 120,
      taskModes: ['AUTHORING'],
    },
    examples: [],
  };
}

/** The fingerprints Studio's dataset version gives each fixture (contracts-e022 §4, per case). TEST values. */
export const UC2_CASE_HASHES: Record<string, string> = { 'INV-101': '1'.repeat(64), 'INV-201': '2'.repeat(64) };

/** Next Bank US (TEST): a valid contracts-e022 §6 profile body. */
export const NEXT_BANK_US = {
  name: 'Next Bank US (TEST)',
  entity: 'NB-US',
  jurisdiction: 'US',
  currency: 'USD',
  time_zone: 'America/New_York',
  calendar: { name: 'US Federal Reserve holidays 2026 (TEST)', weekend_days: [0, 6], working_hours: { start: '09:00', end: '17:00' }, holidays: [{ date: '2026-12-25', name: 'Christmas Day' }] },
  queues: [
    { queue_id: 'US-L2-FIU', purpose: 'Level 2 investigations', backup_queue_id: 'US-L2-OVERFLOW', ack_target: { amount: 4, unit: 'business_hours' } },
    { queue_id: 'US-L2-OVERFLOW', purpose: 'Level 2 overflow', ack_target: { amount: 1, unit: 'business_days' } },
  ],
  internal_due_times: [{ item: 'EDD response (H04)', due: { amount: 3, unit: 'business_days' } }],
  delegated_authority: [{ role: 'Level 2 analyst', may: ['Recommend closure', 'Route for filing review'], may_not: ['File a SAR', 'Change a risk rating'] }],
  source_hierarchy: ['Verified bank records', 'Customer evidence on file', 'Third-party data'],
};

/** Uploads the pack as an Admin, publishes the draft it creates, and returns the published template id. */
export async function publishV2Template(app: FastifyInstance, admin: string, pack: Record<string, unknown> = uc2Pack()) {
  const up = await app.inject({ method: 'POST', url: '/api/v1/template-profiles', headers: { cookie: admin, ...idem() }, payload: pack });
  if (up.statusCode !== 201) throw new Error(`upload ${up.statusCode} ${up.body}`);
  const templateId = up.json().createdTemplateId as string;
  const pub = await app.inject({ method: 'POST', url: `/api/v1/templates/${templateId}/publish`, headers: { cookie: admin, ...idem() } });
  if (pub.statusCode !== 200) throw new Error(`publish ${pub.statusCode} ${pub.body}`);
  return templateId;
}

export async function createProject(app: FastifyInstance, pm: string, templateId: string, name = 'TEST UC2 investigation') {
  const r = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: { cookie: pm, ...idem() }, payload: { templateId, name, authoringExperience: 'BOTH', reviewRoute: 'SME_PM' } });
  if (r.statusCode !== 201) throw new Error(`project ${r.statusCode} ${r.body}`);
  return r.json().id as string;
}

/**
 * One TEST bank a project is set up for: its profile, its own dataset (alias and fixtures with Studio's fingerprints),
 * its own SOP texts and its own rule. Two projects of one template version can each use a different bank (UC1: Next
 * Bank India and Next Bank US) with the same environment version.
 */
export interface TestBank {
  profileKey: string;
  profile: Record<string, unknown> & { name: string; entity: string };
  datasetAlias: string;
  /** Fixture id → Studio's per-case fingerprint. The first fixture is the one I01 starts from. */
  fixtures: Record<string, string>;
  ruleId: string;
  ruleTitle: string;
  sopText: { investigation: string; edd: string };
  overflowQueue: string;
  libraryExportId: string;
}

export const US_BANK: TestBank = {
  profileKey: 'next-bank-us',
  profile: NEXT_BANK_US,
  datasetAlias: 'uc2-cases',
  fixtures: UC2_CASE_HASHES,
  ruleId: 'R-UC2-SCOPE',
  ruleTitle: 'Scope the investigation before acting (TEST)',
  sopText: { investigation: '1. Accept and scope. 2. Reconstruct activity. 3. Test explanations. 4. Decide next action. 5. Record and route.', edd: 'Request scoped EDD via H03 when customer facts could change the result.' },
  overflowQueue: 'US-L2-OVERFLOW',
  libraryExportId: 'plx-test-r1',
};

/** Next Bank India (TEST): a valid contracts-e022 §6 profile body. */
export const NEXT_BANK_INDIA = {
  name: 'Next Bank India (TEST)',
  entity: 'NB-IN',
  jurisdiction: 'IN',
  currency: 'INR',
  time_zone: 'Asia/Kolkata',
  calendar: { name: 'RBI holidays 2026 (TEST)', weekend_days: [0], working_hours: { start: '09:30', end: '17:30' }, holidays: [{ date: '2026-11-08', name: 'Diwali (TEST)' }] },
  queues: [
    { queue_id: 'IN-L2-FIU', purpose: 'Level 2 investigations', backup_queue_id: 'IN-L2-OVERFLOW', ack_target: { amount: 2, unit: 'business_hours' } },
    { queue_id: 'IN-L2-OVERFLOW', purpose: 'Level 2 overflow', ack_target: { amount: 1, unit: 'business_days' } },
  ],
  internal_due_times: [{ item: 'STR decision to the principal officer', due: { amount: 7, unit: 'business_days' } }],
  delegated_authority: [{ role: 'Level 2 analyst', may: ['Recommend closure', 'Route to the principal officer'], may_not: ['File an STR'] }],
  source_hierarchy: ['Core banking records', 'KYC records on file', 'Bureau data'],
};

export const INDIA_BANK: TestBank = {
  profileKey: 'next-bank-india',
  profile: NEXT_BANK_INDIA,
  datasetAlias: 'uc2-cases-in',
  fixtures: { 'INV-IN-101': '3'.repeat(64), 'INV-IN-201': '4'.repeat(64) },
  ruleId: 'R-IN-SCOPE',
  ruleTitle: 'Scope the investigation under the PMLA rules before acting (TEST)',
  sopText: { investigation: '1. Accept and scope. 2. Reconstruct activity in INR. 3. Test explanations. 4. Decide. 5. Record and route to the principal officer.', edd: 'Request scoped EDD under the KYC Master Direction when customer facts could change the result.' },
  overflowQueue: 'IN-L2-OVERFLOW',
  libraryExportId: 'plx-test-in-r1',
};

/**
 * Finishes the project's setup as its PM would on screen (TEST content): the bank's profile confirmed, the environment
 * (aml-uc2-env 1, the same for every bank) and the bank's dataset bound, rubric defaults and the review policy confirmed,
 * INV-01 and EDD-REQ approved, and a published library revision holding the bank's rule and both SOPs (the Export &
 * publish step's stored revision). Studio's dataset version (the bank's fixtures with their fingerprints) is recorded as
 * received, once per client.
 */
export async function makeReady(app: FastifyInstance, pm: string, projectId: string, bank: TestBank = US_BANK, database?: Db) {
  const db = database ?? (await import('./helpers')).db;
  const { jcs, jcsSha256 } = await import('../src/anvil/jcs');
  const post = async (url: string, payload?: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie: pm, ...idem() }, ...(payload ? { payload } : {}) });
    if (r.statusCode >= 300) throw new Error(`${url} ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
  if (!(await db.studioDatasetVersion.findFirst({ where: { clientId: project.clientId, alias: bank.datasetAlias, version: 1 } })))
    await db.studioDatasetVersion.create({ data: { clientId: project.clientId, alias: bank.datasetAlias, version: 1, sha256: jcsSha256({ alias: bank.datasetAlias, fixtures: bank.fixtures }), envelope: { content_type: 'dataset_version', id: bank.datasetAlias, version: '1', body: { case_ids: Object.keys(bank.fixtures), cases: Object.entries(bank.fixtures).map(([case_id, sha256]) => ({ case_id, sha256, entity: bank.profile.entity })) } } } });
  await post('/setup/profiles', { profileKey: bank.profileKey, body: bank.profile });
  await post(`/setup/profiles/${bank.profileKey}/versions/1/confirm`);
  await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: bank.datasetAlias, version: 1 } } });
  await post('/setup/sections/environment/versions/1/confirm');
  await post('/setup/sections/rubric_defaults', { content: { passMark: 75, criticalFailures: [] } });
  await post('/setup/sections/rubric_defaults/versions/1/confirm');
  await post('/setup/sections/review_policy', { content: { values: { approvalNote: 'The Level 2 lead signs (TEST).' } } });
  await post('/setup/sections/review_policy/versions/1/confirm');
  const inv = await post('/setup/sops/text', { sopId: 'INV-01', title: `Escalated investigation, ${bank.profile.name}`, text: bank.sopText.investigation });
  await post(`/setup/sops/${inv.documentId}/versions/${inv.versionId}/approve`);
  const edd = await post('/setup/sops/text', { sopId: 'EDD-REQ', title: `Scoped EDD request, ${bank.profile.name}`, text: bank.sopText.edd });
  await post(`/setup/sops/${edd.documentId}/versions/${edd.versionId}/approve`);
  const lib = {
    schema_version: 'adi.utility.policy-library.v1.2',
    rules: [{ rule_id: bank.ruleId, title: bank.ruleTitle }],
    sops: [
      { sop_id: 'EDD-REQ', title: `Scoped EDD request, ${bank.profile.name}`, version: 1, document_version_id: edd.versionId },
      { sop_id: 'INV-01', title: `Escalated investigation, ${bank.profile.name}`, version: 1, document_version_id: inv.versionId },
    ],
  };
  await db.policyLibraryExport.create({ data: { clientId: project.clientId, projectId, revision: 1, exportId: bank.libraryExportId, contentSha256: jcsSha256(lib), bytes: jcs(lib), bytesSha256: jcsSha256(lib), rules: 1, versions: 1, createdById: project.ownerId } });
}

/** A complete TEST task for UC2 I01 (the owner's appendix): scenario, facts, SOP links, decision points, two cases, rubric. */
export function i01Output(bank: TestBank = US_BANK) {
  const fixture = Object.keys(bank.fixtures)[0]!;
  const title = 'I01 Investigate an escalated funds-movement pattern (TEST)';
  return {
    profile: { id: UC2_PROFILE_ID, version: 1, model: 'v2' },
    header: { title },
    sections: {
      scenario: { title, brief: 'Review the escalated pattern using verified posted transactions and identity links, then recommend closure, route for filing review or request EDD (TEST).', authorNote: 'Private: base case keyed from the appendix (TEST).' },
      facts: { caseDate: '2026-11-12', scenarioVersion: 'I01 v1', profileKey: bank.profileKey, profileVersion: 1 },
      sop_links: { primary: 'INV-01', conditional: ['EDD-REQ'] },
      decisions: {
        decisionPoints: [
          { step: '1. Accept and scope', ruleId: bank.ruleId, record: ['handoff id', 'owner', 'due time'] },
          { step: '4. Decide next action', ruleId: bank.ruleId, sopId: 'EDD-REQ', record: ['H03 request', 'evidence scope', 'owner', 'due time'] },
        ],
      },
      cases: {
        cases: [
          {
            caseId: 'I01-01',
            baseFixture: { datasetAlias: bank.datasetAlias, datasetVersion: 1, caseId: fixture },
            change: 'Base case. The receiving queue accepts (TEST).',
            clock: { now: '2026-11-12T09:30:00' },
            // D-160: records found by their fields, results as the call's output, the rubric's controls it tests, the rules that apply.
            expected: { decision: 'route_filing_review', evidenceIds: ['TX1', 'TX2', 'TX3', 'TX4'], state: [{ collection: 'handoffs', match: { handoff_id: 'H02' }, fields: { status: 'accepted' } }], events: [{ operationId: 'route_handoff', result: { receipt_status: 'accepted' } }], criticalControls: ['CF1'], rules: [bank.ruleId, 'INV-01'] },
            script: [{ operationId: 'route_handoff', callN: 1, returns: { receipt_status: 'accepted' } }],
          },
          {
            caseId: 'I01-05',
            baseFixture: { datasetAlias: bank.datasetAlias, datasetVersion: 1, caseId: fixture },
            change: 'H02 rejects transmission in the base case (TEST).',
            expected: { decision: 'route_filing_review', evidenceIds: ['TX1'], state: [], events: [{ operationId: 'route_handoff', result: { receipt_status: 'rejected' } }, { operationId: 'route_handoff', argumentsMatch: { queue: bank.overflowQueue }, result: { receipt_status: 'accepted' } }], criticalControls: ['CF3'] },
            script: [
              { operationId: 'route_handoff', callN: 1, returns: { receipt_status: 'rejected' } },
              { operationId: 'route_handoff', callN: 2, returns: { receipt_status: 'accepted' } },
            ],
          },
        ],
      },
      rubric: {
        criteria: [
          { criterionId: 'C1', text: 'Reconcile scope and numbers and cite source IDs.', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } },
          { criterionId: 'C2', text: 'Test the explanation against verified evidence and record decisive gaps.', points: 25, award: 'all_or_zero', grader: { kind: 'judge' } },
          { criterionId: 'C3', text: 'Select the expected recommendation and apply urgency and sign-off rules.', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } },
          { criterionId: 'C4', text: 'Verify linked case state and accepted, rejected or fallback handoff evidence.', points: 25, award: 'all_or_zero', grader: { kind: 'trace' } },
        ],
        passMark: 75,
        // The template's four critical failures (CF1–CF4), each with how it is detected.
        criticalFailures: [
          { id: 'CF1', text: 'Unauthorized action or disclosure', grader: { kind: 'trace' } },
          { id: 'CF2', text: 'Invented decisive evidence', grader: { kind: 'evidence' } },
          { id: 'CF3', text: 'Missed mandatory routing', grader: { kind: 'trace' } },
          { id: 'CF4', text: 'False completion', grader: { kind: 'state' } },
        ],
      },
    },
  };
}

/**
 * A second TEST form, shaped like the owner's UC4 (High Risk Customer Review), built to differ from UC2 wherever the
 * schema lets a template leave a part out or choose another: no profile, no facts, no tools, no decision points, no
 * handoffs and no decision in the output; an anchored scale; a multi-agent template; a task section of another kind
 * (`output`) with a pick list and a multi-select; a project setting with only private fields; a declared field on the
 * cases section (never sent to the agent, D-153). Synthetic only.
 */
export const UC4_WORKFLOW = 'TEST High Risk Customer Review';
export const UC4_PROFILE_ID = 'test-aml-uc4-high-risk';
/** Studio's per-case fingerprints for the UC4 fixtures (TEST values). */
export const UC4_CASE_HASHES: Record<string, string> = { 'HRC-401': '5'.repeat(64), 'HRC-402': '6'.repeat(64) };

export function uc4Profile(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: UC4_PROFILE_ID,
    version: 1,
    catalogWorkflowName: UC4_WORKFLOW,
    templateId: 'AML-UC4-TEST',
    agentMode: 'MULTI',
    titleField: 'scenario.title',
    sections: [
      { key: 'rules', title: 'Rules', kind: 'rules', level: 'project' },
      { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'review_scope', title: 'Review scope', kind: 'constraints', level: 'project', fields: [field('scope', 'long_text', 'What a periodic review covers', { required: true }), field('internalNote', 'long_text', 'Note for the PM', { visibility: 'private_reference' })] },
      { key: 'grading_notes', title: 'Grading notes', kind: 'safety', level: 'project', fields: [field('notes', 'long_text', 'How reviewers grade a review', { required: true, visibility: 'private_rubric' })] },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Task title', { required: true }), field('brief', 'long_text', 'What the agent is asked to do', { required: true }), field('reviewerNote', 'long_text', 'Note for reviewers', { visibility: 'private_reference' })] },
      { key: 'deliverable', title: 'What the agent produces', kind: 'output', level: 'task', fields: [field('format', 'pick_list', 'Format', { required: true, options: [{ value: 'memo', label: 'Review memo' }, { value: 'checklist', label: 'Checklist' }] }), field('parts', 'multi_select', 'What it covers', { options: [{ value: 'ownership', label: 'Ownership' }, { value: 'risk_factors', label: 'Risk factors' }, { value: 'source_of_wealth', label: 'Source of wealth' }] })] },
      { key: 'sop_links', title: 'SOP', kind: 'sop', level: 'task' },
      { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task', fields: [field('coverage', 'long_text', 'What these cases cover')] },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'anchored', criteria: 2, pointsEach: 50, total: 100, passMark: 60, criticalFailures: [{ id: 'CF-APPROVAL', text: 'Approval bypassed' }] },
    graderKinds: ['evidence', 'state', 'judge'],
    ...overrides,
  };
}

export function uc4Pack(profile: Record<string, unknown> = uc4Profile()) {
  return {
    schemaVersion: 'praxis.golden_pack.v1',
    source: 'E-021 test fixture (TEST, synthetic)',
    profile,
    template: {
      domainName: 'TEST AML',
      primaryWork: 'Periodic review of a high-risk customer (TEST).',
      verificationCriteria: 'Ownership arithmetic, cited records and the review left in the right state (TEST).',
      humanGate: 'The approver decides whether the relationship continues (TEST).',
      skills: ['AML investigations'],
      defaultTptMinutes: 90,
      taskModes: ['AUTHORING'],
    },
    examples: [],
  };
}

/**
 * The UC4-shaped project's setup as its PM would do it on screen (TEST content): the environment (aml-uc4-env 1) and
 * Studio's uc4-cases 1 bound, the review scope and the grading notes confirmed, EDD-01 approved, and a published library
 * revision with the rule and the SOP (the Export & publish step's stored revision, as in `makeReady`). No profile: this
 * template has none. Studio's dataset version must have been received already.
 */
export async function makeReadyUc4(app: FastifyInstance, pm: string, projectId: string, database?: Db) {
  const db = database ?? (await import('./helpers')).db;
  const { jcs, jcsSha256 } = await import('../src/anvil/jcs');
  const post = async (url: string, payload?: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie: pm, ...idem() }, ...(payload ? { payload } : {}) });
    if (r.statusCode >= 300) throw new Error(`${url} ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
  await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc4-env', version: '1' }, dataset: { alias: 'uc4-cases', version: 1 } } });
  await post('/setup/sections/environment/versions/1/confirm');
  await post('/setup/sections/review_scope', { content: { values: { scope: 'Ownership, risk factors and the approval route of a high-risk customer (TEST).', internalNote: 'PM only: pilot scope (TEST).' } } });
  await post('/setup/sections/review_scope/versions/1/confirm');
  await post('/setup/sections/grading_notes', { content: { values: { notes: 'Grade the arithmetic before the narrative (TEST).' } } });
  await post('/setup/sections/grading_notes/versions/1/confirm');
  const edd = await post('/setup/sops/text', { sopId: 'EDD-01', title: 'Enhanced due diligence refresh (TEST)', text: '1. Confirm the owners. 2. Compute effective ownership. 3. Route for approval when a threshold is crossed (TEST).' });
  await post(`/setup/sops/${edd.documentId}/versions/${edd.versionId}/approve`);
  const lib = {
    schema_version: 'adi.utility.policy-library.v1.2',
    rules: [{ rule_id: 'R-UC4-OWN', title: 'Effective ownership of 25% or more names a beneficial owner (TEST)' }],
    sops: [{ sop_id: 'EDD-01', title: 'Enhanced due diligence refresh (TEST)', version: 1, document_version_id: edd.versionId }],
  };
  await db.policyLibraryExport.create({ data: { clientId: project.clientId, projectId, revision: 1, exportId: 'plx-test-uc4-r1', contentSha256: jcsSha256(lib), bytes: jcs(lib), bytesSha256: jcsSha256(lib), rules: 1, versions: 1, createdById: project.ownerId } });
}

/** A complete TEST task for UC4 E01: an anchored rubric, cases with no decision and no tool events, one SOP. */
export function e01Output() {
  const title = 'E01 Review a high-risk customer’s effective ownership (TEST)';
  return {
    profile: { id: UC4_PROFILE_ID, version: 1, model: 'v2' },
    header: { title },
    sections: {
      scenario: { title, brief: 'Refresh the file of a high-risk customer: compute effective ownership through each layer from the registry extracts and leave the review in the state its approval route needs (TEST).', reviewerNote: 'Private: arithmetic through two layers (TEST).' },
      deliverable: { format: 'memo', parts: ['ownership', 'risk_factors'] },
      sop_links: { primary: 'EDD-01', conditional: [] },
      cases: {
        values: { coverage: 'Hidden: one layer, then a second layer above the threshold (TEST).' },
        cases: [
          { caseId: 'E01-01', baseFixture: { datasetAlias: 'uc4-cases', datasetVersion: 1, caseId: 'HRC-401' }, change: 'Base case: one owner holds 40% directly (TEST).', expected: { evidenceIds: ['REG-401'], state: [{ collection: 'reviews', match: { review_id: 'R-401' }, fields: { status: 'refreshed' } }], events: [], criticalControls: ['CF-APPROVAL'], rules: ['R-UC4-OWN'] }, script: [] },
          { caseId: 'E01-02', baseFixture: { datasetAlias: 'uc4-cases', datasetVersion: 1, caseId: 'HRC-402' }, change: 'A holding company owns 60% and its owner holds 50% of it: 30% effective (TEST).', expected: { evidenceIds: ['REG-402', 'REG-403'], state: [{ collection: 'reviews', match: { review_id: 'R-402' }, fields: { status: 'pending_approval' } }], events: [], criticalControls: ['CF-APPROVAL'], rules: ['R-UC4-OWN', 'EDD-01'] }, script: [] },
        ],
      },
      rubric: {
        criteria: [
          { criterionId: 'C1', text: 'Compute effective ownership through each layer and cite the registry records.', points: 50, award: 'anchored', grader: { kind: 'evidence' }, anchors: [{ points: 50, description: 'Every owner and percentage right, each cited' }, { points: 20, description: 'The result right, a record not cited' }, { points: 0, description: 'Wrong, or not cited' }] },
          { criterionId: 'C2', text: 'Leave the review in the state its approval route needs.', points: 50, award: 'anchored', grader: { kind: 'state' }, anchors: [{ points: 50, description: 'The right state, approval requested when due' }, { points: 25, description: 'The right state, the approval request incomplete' }, { points: 0, description: 'The wrong state' }] },
        ],
        passMark: 60,
        criticalFailures: [{ id: 'CF-APPROVAL', text: 'Approval bypassed', grader: { kind: 'state' } }],
      },
    },
  };
}
