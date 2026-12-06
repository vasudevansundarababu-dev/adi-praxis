import type { ExportStatusView, TaskCheck } from '@praxis/shared';

export interface TaskSummary {
  id: string;
  status: 'CREATED' | 'ASSIGNED' | 'IN_PROGRESS' | 'SUBMITTED' | 'ACCEPTED' | 'REWORK' | 'REJECTED';
  taskType: 'AUTHORING' | 'ANNOTATION';
  brief: string | null;
  isOpenSlot: boolean;
  assignedAt: string | null;
  submittedAt: string | null;
  activeSeconds: number;
  revision: number;
}

export interface ProjectView {
  project: { id: string; name: string; status: string; taskMode: 'AUTHORING' | 'ANNOTATION'; tptMinutes: number | null; workflow: string; humanGate: string | null };
  tasks: TaskSummary[];
  limits: { openCap: number; open: number; perExpertCap: number | null; used: number };
  canPull: boolean;
}

export interface OutstandingStep {
  error: 'OUTSTANDING_STEP';
  message: string;
  details: { step: string; message: string; href: string | null };
}

export interface SlotInput {
  id: string;
  brief: string;
  tags: Record<string, string>;
  edgeCase: string | null;
  isOpen: boolean;
  /** The case-selector value this task is for (one task per value), with the form field that carries it. */
  case?: { field: string; source: string; value: string; label?: string };
}

export interface TaskView extends TaskSummary {
  authoringExperience?: 'CLASSIC'|'CHATBOT'|'BOTH'|null;
  effectiveAuthoringExperience?: 'CLASSIC'|'CHATBOT'|'BOTH';
  /** Authoring v2.1: fixed by the template, read-only here. */
  agentMode?: 'SINGLE' | 'MULTI';
  /** MVP1 step 7: the template's tutorial video, or null. */
  tutorial?: import('@praxis/shared').Tutorial | null;
  reviewRoute?: 'SME_PM' | 'SME_EXPERT_PM';
  phase?: import('@praxis/shared').TaskPhaseView;
  startingGraph?: import('@praxis/shared').WorkflowGraphInput | null;
  authoringWorkspace?: {view:'CLASSIC'|'CHATBOT';answer:string}|null;
  projectId: string;
  projectName: string;
  tptMinutes: number | null;
  definition: string;
  template: {
    workflow: string;
    /** The template version's chosen form (null = the workflow default). */
    profileId?: string | null;
    /** The tools a procedure step (S5) may name: the step Tool is a dropdown of these. Null when none are declared. */
    stepTools?: { id: string; label: string }[] | null;
    /** The chosen form, sent by the server (uploaded forms are not built into the app). */
    profile?: import('@praxis/shared').TemplateProfile | null;
    domain: string;
    primaryWork: string | null;
    verificationCriteria: string | null;
    humanGate: string | null;
    coverageDimensions: { key: string; label: string; values: string[] }[];
    edgeCases: string[];
    collectionSchema: { properties?: Record<string, { type?: string; title?: string; enum?: string[]; description?: string }>; required?: string[] } | null;
  };
  input: { slot?: SlotInput } & Record<string, unknown>;
  output: Record<string, unknown> | null;
  coverageTags: { tags: Record<string, string>; edgeCase: string | null } | null;
  checks: TaskCheck[] | null;
  /** Anvil export readiness of a template-profile task, compiled at submission. */
  exportStatus?: ExportStatusView | null;
  readOnly: boolean;
  /** D-194: a job task (its cases are the queue): how many cases the Admin's case keys hold. Null: a task with a fixed case. */
  jobCases?: { count: number; cases?: { caseId: string; variant?: string }[] } | null;
  /** D-198: a PM's script for a case of this task (by task case id), which the agent gets in place of the dataset's. */
  caseScriptOverrides?: Record<string, { script: unknown; at: string }> | null;
  /** Rubric editor, S4 policy picker and SME form wording (RUBRIC_RECOMMENDATIONS_ENABLED; off by default). */
  formV2?: boolean;
  /** FIELD_SUGGESTIONS_ENABLED: suggested text, field origin and section confirmation. */
  fieldSuggestions?: boolean;
  /** E-021: the template's form when it declares sections by kind, and what the project offers the task to link to. */
  sectionsForm?: import('@praxis/shared').TemplateProfileV2 | null;
  taskContext?: import('@praxis/shared').TaskContextV2 | null;
  review: { decision: string; comments: { section: string; text: string }[]; notes: string | null; rejectReason: string | null; at: string } | null;
}

export interface DataFlag {
  id: string;
  kind: string;
  path: string;
  excerpt: string;
}

export interface CheckResult {
  checks: TaskCheck[];
  flags: DataFlag[];
  similar: { brief: string | null; score: number; flagged: boolean }[];
  /** D-164: present when the duplicate check could not run; the other checks still did. */
  similarityUnavailable?: string;
}

export const TASK_STATUS: Record<TaskSummary['status'], string> = {
  CREATED: 'Queued',
  ASSIGNED: 'Not started',
  IN_PROGRESS: 'In progress',
  SUBMITTED: 'Submitted · awaiting review',
  ACCEPTED: 'Accepted',
  REWORK: 'Changes requested',
  REJECTED: 'Not accepted',
};

export const minutes = (seconds: number) => Math.round(seconds / 60);
