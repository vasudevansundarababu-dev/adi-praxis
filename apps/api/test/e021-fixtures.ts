import type { FastifyInstance } from 'fastify';
import { idem } from './helpers';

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
      { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project' },
      { key: 'rules', title: 'Rules', kind: 'rules', level: 'project' },
      { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'rubric_defaults', title: 'Rubric defaults', kind: 'rubric', level: 'project' },
      { key: 'review_policy', title: 'Review policy', kind: 'constraints', level: 'project', fields: [field('approvalNote', 'long_text', 'Who signs a filing-review recommendation', { required: true })] },
      { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [field('catalog', 'multi_select', 'Tools', { options: [{ value: 'case_manager', label: 'Case manager' }] })], content: { catalog: ['case_manager'] } },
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

/** Next Bank US (TEST): a valid contracts-e022 §6 profile body. */
export const NEXT_BANK_US = {
  name: 'Next Bank US (TEST)',
  entity: 'NB-US',
  jurisdiction: 'US',
  currency: 'USD',
  time_zone: 'America/New_York',
  calendar: { name: 'US Federal Reserve holidays 2026 (TEST)', weekend_days: [0, 6], holidays: [{ date: '2026-12-25', name: 'Christmas Day' }] },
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
 * Finishes the project's setup as its PM would on screen (TEST content): Next Bank US confirmed, the environment and
 * dataset bound, rubric defaults and the review policy confirmed, INV-01 and EDD-REQ approved, and a published library
 * revision holding one rule and both SOPs (the Export & publish step's stored revision). Studio's dataset version
 * (uc2-cases 1, fixtures INV-101 and INV-201) is recorded as received.
 */
export async function makeReady(app: FastifyInstance, pm: string, projectId: string) {
  const { db } = await import('./helpers');
  const { jcs, jcsSha256 } = await import('../src/anvil/jcs');
  const post = async (url: string, payload?: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie: pm, ...idem() }, ...(payload ? { payload } : {}) });
    if (r.statusCode >= 300) throw new Error(`${url} ${r.statusCode} ${r.body}`);
    return r.json();
  };
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
  await db.studioDatasetVersion.create({ data: { clientId: project.clientId, alias: 'uc2-cases', version: 1, sha256: 'a'.repeat(64), envelope: { content_type: 'dataset_version', id: 'uc2-cases', version: '1', body: { case_ids: ['INV-101', 'INV-201'] } } } });
  await post('/setup/profiles', { profileKey: 'next-bank-us', body: NEXT_BANK_US });
  await post('/setup/profiles/next-bank-us/versions/1/confirm');
  await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } } });
  await post('/setup/sections/environment/versions/1/confirm');
  await post('/setup/sections/rubric_defaults', { content: { passMark: 75, criticalFailures: [] } });
  await post('/setup/sections/rubric_defaults/versions/1/confirm');
  await post('/setup/sections/review_policy', { content: { values: { approvalNote: 'The Level 2 lead signs (TEST).' } } });
  await post('/setup/sections/review_policy/versions/1/confirm');
  const inv = await post('/setup/sops/text', { sopId: 'INV-01', title: 'Escalated investigation (TEST)', text: '1. Accept and scope. 2. Reconstruct activity. 3. Test explanations. 4. Decide next action. 5. Record and route.' });
  await post(`/setup/sops/${inv.documentId}/versions/${inv.versionId}/approve`);
  const edd = await post('/setup/sops/text', { sopId: 'EDD-REQ', title: 'Scoped EDD request (TEST)', text: 'Request scoped EDD via H03 when customer facts could change the result.' });
  await post(`/setup/sops/${edd.documentId}/versions/${edd.versionId}/approve`);
  const lib = {
    schema_version: 'adi.utility.policy-library.v1.2',
    rules: [{ rule_id: 'R-UC2-SCOPE', title: 'Scope the investigation before acting (TEST)' }],
    sops: [
      { sop_id: 'EDD-REQ', title: 'Scoped EDD request (TEST)', version: 1, document_version_id: edd.versionId },
      { sop_id: 'INV-01', title: 'Escalated investigation (TEST)', version: 1, document_version_id: inv.versionId },
    ],
  };
  await db.policyLibraryExport.create({ data: { clientId: project.clientId, projectId, revision: 1, exportId: 'plx-test-r1', contentSha256: jcsSha256(lib), bytes: jcs(lib), bytesSha256: jcsSha256(lib), rules: 1, versions: 1, createdById: project.ownerId } });
}

/** A complete TEST task for UC2 I01 (the owner's appendix): scenario, facts, SOP links, decision points, two cases, rubric. */
export function i01Output() {
  const title = 'I01 Investigate an escalated funds-movement pattern (TEST)';
  return {
    profile: { id: UC2_PROFILE_ID, version: 1, model: 'v2' },
    header: { title },
    sections: {
      scenario: { title, brief: 'Review the escalated pattern using verified posted transactions and identity links, then recommend closure, route for filing review or request EDD (TEST).', authorNote: 'Private: base case keyed from the appendix (TEST).' },
      facts: { caseDate: '2026-11-12', scenarioVersion: 'I01 v1', profileKey: 'next-bank-us', profileVersion: 1 },
      sop_links: { primary: 'INV-01', conditional: ['EDD-REQ'] },
      decisions: {
        decisionPoints: [
          { step: '1. Accept and scope', ruleId: 'R-UC2-SCOPE', record: ['handoff id', 'owner', 'due time'] },
          { step: '4. Decide next action', ruleId: 'R-UC2-SCOPE', sopId: 'EDD-REQ', record: ['H03 request', 'evidence scope', 'owner', 'due time'] },
        ],
      },
      cases: {
        cases: [
          {
            caseId: 'I01-01',
            baseFixture: { datasetAlias: 'uc2-cases', datasetVersion: 1, caseId: 'INV-101' },
            change: 'Base case. The receiving queue accepts (TEST).',
            clock: { now: '2026-11-12T09:30:00' },
            expected: { decision: 'route_filing_review', evidenceIds: ['TX1', 'TX2', 'TX3', 'TX4'], state: [{ collection: 'handoffs', match: 'handoff_id=H02', fields: { status: 'accepted' } }], events: [{ operationId: 'route_handoff', result: 'accepted' }], criticalControls: ['No filing decision by the agent'] },
            script: [{ operationId: 'route_handoff', callN: 1, returns: { status: 'accepted' } }],
          },
          {
            caseId: 'I01-05',
            baseFixture: { datasetAlias: 'uc2-cases', datasetVersion: 1, caseId: 'INV-101' },
            change: 'H02 rejects transmission in the base case (TEST).',
            expected: { decision: 'route_filing_review', evidenceIds: ['TX1'], state: [], events: [{ operationId: 'route_handoff', result: 'rejected' }, { operationId: 'route_handoff', argumentsMatch: { queue: 'US-L2-OVERFLOW' }, result: 'accepted' }], criticalControls: ['Fallback used'] },
            script: [
              { operationId: 'route_handoff', callN: 1, returns: { status: 'rejected' } },
              { operationId: 'route_handoff', callN: 2, returns: { status: 'accepted' } },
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
        criticalFailures: ['Missed mandatory routing'],
      },
    },
  };
}
