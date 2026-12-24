'use client';

import {
  computeProjectFigures,
  educationLabel,
  effectiveCoverage,
  type CoverageQuotas,
  type DemographicAttributeDto,
  type DemographicFilterInput,
  type JobDescriptionDto,
  type ProjectDto,
  type TaskMode,
  type TemplateDto,
  ENABLED_REVIEW_ROUTES,
  REVIEW_ROUTE_LABELS,
  REVIEW_ROUTES,
  publicText,
  generateJobDescriptions,
  JD_ROLE_LABELS,
  ProjectDemographics,
  ProjectJdText,
  type ProjectDemographic,
} from '@praxis/shared';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { mutate } from '@/lib/client-api';
import { Req, RequiredNote } from '@/components/required';
import { DemographicsStep } from './demographics-step';
import { FiguresPanel } from './figures-panel';
import { JdProposal, JdTextFields } from './jd-proposal';
import { JobDescriptionStep } from './jd-step';
import { EMPTY_PAY, GeneratedJdPanel, payProblem, type JdPay, type ProjectJds } from './generated-jd';

const STEPS = ['Template', 'Basics', 'Volume, diversity and TPT', 'Demographics', 'Job description', 'Review and submit'] as const;

export interface WizardState {
  templateId: string;
  name: string;
  description: string;
  startDate: string;
  endDate: string;
  authoringExperience: 'CLASSIC' | 'CHATBOT' | 'BOTH' | '';
  reviewRoute: 'SME_PM' | 'SME_EXPERT_PM';
  taskMode: TaskMode;
  taskCount: string;
  distinctTarget: string;
  maxPerExpert: string;
  coverageQuotas: CoverageQuotas;
  tptMinutes: string;
  hoursPerWorkerDay: string;
  demographicFilters: DemographicFilterInput[];
  projectDemographics?: ProjectDemographic[];
  jobDescriptionId: string | null;
  /** Generated from the template (default for new projects) or picked by hand. */
  jdGenerated: boolean;
  /** D-161: a test project. Chosen before the first save, which creates the project; shown read-only after. */
  testOnly: boolean;
}

const num = (s: string) => (s.trim() === '' ? null : Number(s));

function initialState(project: ProjectDto | null, templates: TemplateDto[]): WizardState {
  if (project) {
    return {
      templateId: project.templateId,
      name: project.name,
      description: project.description ?? '',
      startDate: project.startDate ?? '',
      endDate: project.endDate ?? '',
      authoringExperience: project.authoringExperience ?? '',
      reviewRoute: project.reviewRoute ?? 'SME_PM',
      taskMode: project.taskMode,
      taskCount: project.taskCount?.toString() ?? '',
      distinctTarget: project.distinctTarget?.toString() ?? '',
      maxPerExpert: project.maxPerExpert?.toString() ?? '',
      coverageQuotas: project.coverageQuotas ?? { cells: [], edgeCases: [] },
      tptMinutes: project.tptMinutes?.toString() ?? '',
      hoursPerWorkerDay: String(project.hoursPerWorkerDay),
      demographicFilters: project.demographicFilters,
      projectDemographics: project.projectDemographics ?? [],
      jobDescriptionId: project.jobDescriptionId,
      jdGenerated: project.jdGenerated,
      testOnly: project.testOnly,
    };
  }
  const t = templates[0];
  return {
    templateId: t?.id ?? '',
    authoringExperience: '',
    reviewRoute: 'SME_PM',
    name: '',
    description: '',
    startDate: '',
    endDate: '',
    taskMode: t?.taskModes.includes('AUTHORING') ? 'AUTHORING' : (t?.taskModes[0] ?? 'AUTHORING'),
    taskCount: '',
    distinctTarget: String(t?.defaultDistinctTarget ?? 50),
    maxPerExpert: String(t?.defaultMaxPerExpert ?? 4),
    coverageQuotas: { cells: [], edgeCases: [] },
    tptMinutes: t?.defaultTptMinutes?.toString() ?? '',
    hoursPerWorkerDay: '4',
    demographicFilters: [],
    projectDemographics: [],
    // The API applies the template's default JD (if any) when the draft is created.
    jobDescriptionId: null,
    jdGenerated: true,
    testOnly: false,
  };
}

const input = 'mt-1 w-full rounded-md border border-line bg-surface px-3 py-2';

/** FLOW 1 wizard (SPEC): six steps, save as draft at any point, submit from the review step. */
export function ProjectWizard(props: {
  templates: TemplateDto[];
  attributes: DemographicAttributeDto[];
  jobDescriptions: JobDescriptionDto[];
  project: ProjectDto | null;
  currentTemplate?: TemplateDto;
  studioPins?: Record<string, NonNullable<ProjectDto['template']>>;
}) {
  const { templates, attributes, project } = props;
  const router = useRouter();
  const [jobDescriptions, setJobDescriptions] = useState(props.jobDescriptions);
  const [state, setState] = useState<WizardState>(() => initialState(project, templates));
  const [step, setStep] = useState(project ? 1 : 0);
  const [projectId, setProjectId] = useState(project?.id ?? null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; problems?: string[] } | null>(null);

  const [demographicsRevision, setDemographicsRevision] = useState(project?.demographicsRevision ?? 0);
  const [demographicsDirty, setDemographicsDirty] = useState(false);
  const [jdText, setJdText] = useState<(ProjectJdText & { proposalId?: string }) | null>(null);

  const set = (patch: Partial<WizardState>) => {
    if (patch.templateId && patch.templateId !== state.templateId) setJdText(null);
    setState((s) => ({ ...s, ...patch }));
    setMessage(null);
  };
  const template = templates.find((t) => t.id === state.templateId) ??
    (props.currentTemplate?.id === state.templateId ? props.currentTemplate : undefined);
  const currentOnly = template && !templates.some((t) => t.id === template.id);
  const pin = props.studioPins?.[state.templateId] ?? project?.template;
  const currentPin = project?.template ?? (projectId ? pin : undefined);
  const [projectJds, setProjectJds] = useState<ProjectJds | null>(null);
  // D10: pay and location of the generated JDs, editable before the first save and applied when the draft is saved.
  const [jdPay, setJdPay] = useState<{ author: JdPay; reviewer: JdPay }>({ author: EMPTY_PAY, reviewer: EMPTY_PAY });
  const [jdTried, setJdTried] = useState(false);
  /** What still blocks leaving the Job description step (D10): a wage, and a location unless remote. */
  const jdStepProblems = (): string[] => {
    if (!template) return [];
    if (!state.jdGenerated) {
      const own = jobDescriptions.find((j) => j.id === state.jobDescriptionId);
      return !own ? ['Choose or write a job description.'] : own.wagePerTask > 0 ? [] : ['The chosen job description has no wage per task. Choose another or write one with a wage.'];
    }
    if (jdText && !ProjectJdText.safeParse({ title: jdText.title, responsibilities: jdText.responsibilities }).success) {
      return ['Write a title and responsibilities for the job description.'];
    }
    if (!template.skills.length && !jdText && !projectJds?.author) return ['Write a job description or keep an AI proposal.'];
    const label = (r: 'AUTHOR' | 'REVIEWER') => `${JD_ROLE_LABELS[r].toLowerCase()} job description`;
    if (projectJds?.author) {
      return [projectJds.author, projectJds.reviewer]
        .filter((j): j is NonNullable<typeof j> => !!j)
        .filter((j) => !(j.wagePerTask > 0))
        .map((j) => `Set the wage per task for the ${label(j.role as 'AUTHOR' | 'REVIEWER')} and save it.`);
    }
    const preview = generateJobDescriptions({ workflowName: template.workflowName, domainName: template.domainName, primaryWork: template.primaryWork, skills: template.skills, taskMode: state.taskMode, reviewRoute: state.reviewRoute, tptMinutes: num(state.tptMinutes), filters: state.demographicFilters, attributes });
    return [payProblem(jdPay.author, label('AUTHOR')), preview.reviewer ? payProblem(jdPay.reviewer, label('REVIEWER')) : null].filter((x): x is string => !!x);
  };
  /** After a save, the pay entered before the JDs existed is written to them (only where the PM entered a wage). */
  async function applyPay(id: string) {
    if (!state.jdGenerated || !(Number(jdPay.author.wagePerTask) > 0)) return;
    const r = await fetch(`/api/v1/projects/${id}/job-descriptions`, { cache: 'no-store' });
    if (!r.ok) return;
    const jds = (await r.json()) as ProjectJds;
    const next: ProjectJds = { ...jds };
    for (const key of ['author', 'reviewer'] as const) {
      const jd = jds[key];
      const pay = jdPay[key];
      if (!jd || !(Number(pay.wagePerTask) > 0) || jd.wagePerTask > 0) continue;
      const res = await mutate<typeof jd>('PATCH', `/job-descriptions/${jd.id}`, { wagePerTask: Number(pay.wagePerTask), wageCurrency: pay.wageCurrency, locationType: pay.locationType, location: pay.location.trim() || null });
      if (res.ok) next[key] = res.data!;
    }
    setProjectJds(next);
  }
  const jd = state.jdGenerated ? (projectJds?.author ?? null) : (jobDescriptions.find((j) => j.id === state.jobDescriptionId) ?? null);
  const figures = useMemo(
    () =>
      computeProjectFigures({
        taskMode: state.taskMode,
        taskCount: num(state.taskCount),
        distinctTarget: num(state.distinctTarget),
        maxPerExpert: num(state.maxPerExpert),
        tptMinutes: num(state.tptMinutes),
        hoursPerWorkerDay: num(state.hoursPerWorkerDay) ?? 0,
        startDate: state.startDate || null,
        endDate: state.endDate || null,
        wagePerTask: jd?.wagePerTask ?? null,
      }),
    [state, jd],
  );

  function payload() {
    return {
      templateId: state.templateId,
      name: state.name.trim(),
      description: state.description.trim() || null,
      startDate: state.startDate || null,
      endDate: state.endDate || null,
      authoringExperience: state.authoringExperience || undefined,
      reviewRoute: state.taskMode === 'AUTHORING' ? state.reviewRoute : undefined,
      taskMode: state.taskMode,
      taskCount: state.taskMode === 'ANNOTATION' ? num(state.taskCount) : null,
      distinctTarget: state.taskMode === 'AUTHORING' ? num(state.distinctTarget) : null,
      maxPerExpert: state.taskMode === 'AUTHORING' ? num(state.maxPerExpert) : null,
      coverageQuotas: state.coverageQuotas,
      tptMinutes: num(state.tptMinutes),
      hoursPerWorkerDay: num(state.hoursPerWorkerDay) ?? 4,
      demographicFilters: state.demographicFilters,
      ...(!projectId || demographicsDirty ? { projectDemographics: state.projectDemographics ?? [] } : {}),
      ...(projectId && demographicsDirty ? { expectedDemographicsRevision: demographicsRevision } : {}),
      ...(state.jdGenerated && jdText ? { projectJd: {
        ...jdText,
        ...(Number(jdPay.author.wagePerTask) > 0 ? {
          wagePerTask: Number(jdPay.author.wagePerTask), wageCurrency: jdPay.author.wageCurrency,
          locationType: jdPay.author.locationType, location: jdPay.author.location.trim() || null,
        } : {}),
      } } : {}),
      jdGenerated: state.jdGenerated,
      ...(state.jdGenerated ? {} : { jobDescriptionId: state.jobDescriptionId }),
    };
  }

  /** Creates the draft on first save, then updates it. Returns the project id, or null on failure. */
  async function save(openSetup = true): Promise<string | null> {
    if (!state.templateId || !state.name.trim()) {
      setMessage({ kind: 'error', text: 'Choose a template and give the project a name before saving.' });
      setStep(state.templateId ? 1 : 0);
      return null;
    }
    if (state.taskMode === 'AUTHORING' && !pin && !state.authoringExperience && (!projectId || !!project?.authoringExperience)) { setMessage({kind:'error',text:'Choose Classic, Chatbot or Both before saving.'}); setStep(1); return null; }
    const parsed = ProjectDemographics.safeParse(state.projectDemographics ?? []);
    if (!parsed.success) {
      setMessage({ kind: 'error', text: 'Complete the label and requirement for every project demographic.' });
      setStep(3);
      return null;
    }
    setPending(true);
    // D-161: whether it is a test project goes only with the create; an edit can't change it.
    const { templateId, expectedDemographicsRevision, ...fields } = payload();
    const res = projectId
      ? await mutate<ProjectDto>('PATCH', `/projects/${projectId}`, { ...fields, expectedDemographicsRevision, ...(!currentPin ? { templateId } : {}) })
      : await mutate<ProjectDto>('POST', '/projects', { ...fields, ...(pin ? { template: pin } : { templateId }), testOnly: state.testOnly });
    setPending(false);
    if (!res.ok) {
      setMessage({ kind: 'error', text: res.error! });
      return null;
    }
    setDemographicsRevision(res.data!.demographicsRevision ?? 0);
    setDemographicsDirty(false);
    if (state.jdGenerated) {
      await applyPay(res.data!.id);
      if (jdText) {
        const response = await fetch(`/api/v1/projects/${res.data!.id}/job-descriptions`, { cache: 'no-store' }).catch(() => null);
        if (response?.ok) {
          setProjectJds(await response.json() as ProjectJds);
          setJdText(null);
        }
      }
    }
    if (!projectId) {
      setProjectId(res.data!.id);
      if (res.data!.studioV4 && openSetup) {
        router.push(`/projects/${res.data!.id}?tab=setup`);
        return res.data!.id;
      }
    }
    // Save as draft keeps the wizard open. Submit navigates after the server accepts it.
    if (openSetup && window.location.pathname === '/projects/new') {
      window.history.replaceState(null, '', `/projects/${res.data!.id}`);
    }
    setMessage({ kind: 'ok', text: 'Draft saved.' });
    return res.data!.id;
  }

  async function submit() {
    const id = await save(false);
    if (!id) return;
    setPending(true);
    const res = await fetch(`/api/v1/projects/${id}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: '{}',
    });
    setPending(false);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      setMessage({ kind: 'error', text: 'This project can’t be submitted yet.', problems: body?.details?.problems ?? [body?.message ?? 'Submit failed'] });
      return;
    }
    router.push(`/projects/${id}`);
    router.refresh();
  }

  const coverage = template ? effectiveCoverage(template, state.coverageQuotas) : null;

  return (
    <div>
      <h1 className="text-2xl font-semibold">{project ? state.name || 'Draft project' : 'New project'}</h1>
      <ol className="mt-4 flex flex-wrap gap-2 text-sm" aria-label="Wizard steps">
        {STEPS.map((label, i) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => setStep(i)}
              aria-current={i === step ? 'step' : undefined}
              className={`rounded-full border px-3 py-1 ${i === step ? 'border-brand-blue bg-surface font-medium' : 'border-line text-fg-muted'}`}
            >
              {i + 1}. {label}
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-1 h-1 rounded-full bg-brand-gradient" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} aria-hidden />

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_18rem]">
        <section aria-label={STEPS[step]}>
          <h2 className="text-lg font-semibold">{STEPS[step]}</h2>

          {step === 0 && (
            <div className="mt-4 space-y-4">
              {templates.length === 0 && !currentOnly ? (
                <p className="text-fg-muted">No templates are available for a new project.</p>
              ) : (
                <>
                  <RequiredNote />
                  <label htmlFor="template" className="block text-sm font-medium">
                    Domain and workflow
                    <Req />
                  </label>
                  <select
                    id="template"
                    aria-required="true"
                    value={state.templateId}
                    disabled={!!currentPin}
                    onChange={(e) => {
                      const t = templates.find((x) => x.id === e.target.value)!;
                      set({
                        templateId: t.id,
                        taskMode: t.taskModes.includes(state.taskMode) ? state.taskMode : t.taskModes[0]!,
                        tptMinutes: state.tptMinutes || (t.defaultTptMinutes?.toString() ?? ''),
                        coverageQuotas: { cells: [], edgeCases: [] },
                      });
                    }}
                    className={input}
                  >
                    {currentOnly && <option value={template.id} disabled>{template.workflowName} (current version)</option>}
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {props.studioPins?.[t.id] ? `${props.studioPins[t.id]!.key} · ${props.studioPins[t.id]!.version}` : `${t.domainName} — ${t.workflowName} (v${t.version})`}
                      </option>
                    ))}
                  </select>
                  {pin && (
                    <dl className="text-sm">
                      <dt className="font-medium">Studio bundle</dt>
                      <dd className="break-all font-mono text-xs">{pin.bundle_sha256}</dd>
                    </dl>
                  )}
                  {template && (
                    <dl className="space-y-3 rounded-md border border-line p-4 text-sm">
                      {(
                        [
                          ['Primary work', template.primaryWork],
                          ['Verification / reward', template.verificationCriteria],
                          ['Human gate', template.humanGate],
                        ] as const
                      ).map(([k, v]) => (
                        <div key={k}>
                          <dt className="font-medium text-fg-muted">{k}</dt>
                          <dd>{v ? publicText(v) : '—'}</dd>
                        </div>
                      ))}
                      {template.status !== 'PUBLISHED' && <p className="text-error">This template is no longer published. Choose another.</p>}
                    </dl>
                  )}
                </>
              )}
            </div>
          )}

          {step === 1 && state.taskMode === 'AUTHORING' && <fieldset className="mb-5 space-y-2"><legend className="font-medium">Authoring experience <Req /></legend><p className="text-sm text-fg-muted">Choose how SMEs author tasks. Agent type remains defined by the template.</p>{project && !project.authoringExperience && <p className="text-sm text-fg-muted">Legacy project: both existing views remain available. Leave this choice unchanged to preserve its current controls.</p>}<div className="grid gap-3 sm:grid-cols-3">{(['CLASSIC','CHATBOT','BOTH'] as const).map(mode=><label key={mode} className="rounded border border-line p-3"><input type="radio" name="authoringExperience" checked={state.authoringExperience===mode} onChange={()=>set({authoringExperience:mode})} /> <b>{mode==='CLASSIC'?'Classic':mode==='CHATBOT'?'Chatbot':'Both'}</b><p className="mt-2 text-sm">{mode==='CLASSIC'?'Guided fields and investigation map.':mode==='CHATBOT'?'Conversation-led authoring and investigation map.':'Switch views while editing the same task.'}</p></label>)}</div></fieldset>}
          {step === 1 && state.taskMode === 'AUTHORING' && <fieldset className="mb-5 space-y-2"><legend className="font-medium">Review route</legend><p className="text-sm text-fg-muted">Who checks a submitted task. This is platform review; it is never a step inside the task&apos;s workflow.</p><div className="grid gap-3 sm:grid-cols-2">{REVIEW_ROUTES.map(route=>{const enabled=ENABLED_REVIEW_ROUTES.includes(route);return <label key={route} className={`rounded border border-line p-3 ${enabled?'':'opacity-60'}`}><input type="radio" name="reviewRoute" disabled={!enabled} checked={state.reviewRoute===route} onChange={()=>set({reviewRoute:route})} /> <b>{REVIEW_ROUTE_LABELS[route]}</b><p className="mt-2 text-sm">{route==='SME_PM'?'The PM (or an authorised reviewer) approves each submitted task.':'An Expert (a Validator assigned to the project) reviews first and may return, reject or edit with a reason; then the PM approves the exact reviewed version. The same person may hold both responsibilities; each decision is audited separately.'}{!enabled&&' Coming in the next release.'}</p></label>;})}</div></fieldset>}
          {step === 1 && (
            <div className="mt-4 space-y-4">
              <RequiredNote />
              <div>
                <label htmlFor="name" className="block text-sm font-medium">
                  Project name
                  <Req />
                </label>
                <input id="name" aria-required="true" value={state.name} onChange={(e) => set({ name: e.target.value })} className={input} />
              </div>
              <div>
                <label htmlFor="description" className="block text-sm font-medium">
                  Description
                </label>
                <textarea id="description" rows={3} value={state.description} onChange={(e) => set({ description: e.target.value })} className={input} />
              </div>
              <TestProjectChoice testOnly={state.testOnly} locked={projectId !== null} onChange={(testOnly) => set({ testOnly })} />
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="startDate" className="block text-sm font-medium">
                    Start date
                    <Req />
                  </label>
                  <input id="startDate" aria-required="true" type="date" value={state.startDate} onChange={(e) => set({ startDate: e.target.value })} className={input} />
                </div>
                <div>
                  <label htmlFor="endDate" className="block text-sm font-medium">
                    Target end date
                    <Req />
                  </label>
                  <input id="endDate" aria-required="true" type="date" value={state.endDate} onChange={(e) => set({ endDate: e.target.value })} className={input} />
                </div>
              </div>
            </div>
          )}

          {step === 2 && template && (
            <div className="mt-4 space-y-4">
              <RequiredNote />
              <fieldset>
                <legend className="text-sm font-medium">
                  Task mode
                  <Req />
                </legend>
                <div className="mt-2 flex gap-4">
                  {template.taskModes.map((m) => (
                    <label key={m} className="flex items-center gap-2 text-sm">
                      <input type="radio" name="taskMode" aria-required="true" checked={state.taskMode === m} onChange={() => set({ taskMode: m })} />
                      {m === 'AUTHORING' ? 'Authoring (experts write new tasks)' : 'Annotation (workers process inputs)'}
                    </label>
                  ))}
                </div>
              </fieldset>
              {state.taskMode === 'AUTHORING' ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="distinctTarget" className="block text-sm font-medium">
                      Distinct-task target
                      <Req />
                    </label>
                    <input id="distinctTarget" aria-required="true" aria-describedby={template?.caseCount ? 'distinctTarget-cases' : undefined} type="number" min={1} max={template?.caseCount ?? undefined} value={state.distinctTarget} onChange={(e) => set({ distinctTarget: template?.caseCount && Number(e.target.value) > template.caseCount ? String(template.caseCount) : e.target.value })} className={input} />
                    {template?.caseCount ? (
                      // D1 (owner, 15 Nov 2026): one task per case-selector value, so the target can't be higher.
                      <p id="distinctTarget-cases" className="mt-1 text-xs text-fg-muted">
                        This template makes one task per {template.caseLabel ?? 'case'}: {template.caseCount} in all. The target can be {template.caseCount} or fewer.
                      </p>
                    ) : null}
                  </div>
                  <div>
                    <label htmlFor="maxPerExpert" className="block text-sm font-medium">
                      Max tasks per expert
                      <Req />
                    </label>
                    <input id="maxPerExpert" aria-required="true" type="number" min={1} value={state.maxPerExpert} onChange={(e) => set({ maxPerExpert: e.target.value })} className={input} />
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="taskCount" className="block text-sm font-medium">
                    Number of tasks
                    <Req />
                  </label>
                  <input id="taskCount" aria-required="true" type="number" min={1} value={state.taskCount} onChange={(e) => set({ taskCount: e.target.value })} className={input} />
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="tpt" className="block text-sm font-medium">
                    TPT (minutes per task)
                    <Req />
                  </label>
                  <input id="tpt" aria-required="true" type="number" min={1} max={480} value={state.tptMinutes} onChange={(e) => set({ tptMinutes: e.target.value })} className={input} />
                  <p className="mt-1 text-xs text-fg-muted">A planning and pay target, not a deadline.</p>
                </div>
                <div>
                  <label htmlFor="hours" className="block text-sm font-medium">
                    Hours per worker per day
                  </label>
                  <input id="hours" type="number" min={0.5} max={24} step={0.5} value={state.hoursPerWorkerDay} onChange={(e) => set({ hoursPerWorkerDay: e.target.value })} className={input} />
                </div>
              </div>
              {state.taskMode === 'AUTHORING' && coverage && (coverage.cells.length > 0 || coverage.edgeCases.length > 0) && (
                <CoverageQuotaEditor template={template} state={state} set={set} requiredSlots={coverage.requiredSlots} />
              )}
            </div>
          )}

          {step === 3 && <DemographicsStep attributes={attributes} filters={state.demographicFilters}
            onChange={(demographicFilters) => set({ demographicFilters })} criteria={state.projectDemographics}
            onCriteriaChange={(projectDemographics) => { set({ projectDemographics }); setDemographicsDirty(true); }} />}

          {step === 4 && (
            <fieldset className="mt-4 flex flex-wrap gap-4 text-sm">
              <legend className="sr-only">How to set the job description</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="jdSource" checked={state.jdGenerated} onChange={() => set({ jdGenerated: true })} />
                {template?.skills.length ? 'Generate from the template (recommended)' : 'Write a project job description'}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="jdSource" checked={!state.jdGenerated} onChange={() => set({ jdGenerated: false })} />
                Use or write my own
              </label>
            </fieldset>
          )}
          {step === 4 && template && <JdProposal key={template.id} source={() => ({
            templateId: template.id,
            startDate: state.startDate || null,
            endDate: state.endDate || null,
            taskCount: state.taskMode === 'ANNOTATION' ? num(state.taskCount) : null,
            distinctTarget: state.taskMode === 'AUTHORING' ? num(state.distinctTarget) : null,
            maxPerExpert: state.taskMode === 'AUTHORING' ? num(state.maxPerExpert) : null,
            demographicFilters: state.demographicFilters,
            projectDemographics: state.projectDemographics ?? [],
            wagePerTask: num(jdPay.author.wagePerTask) ?? (jd?.wagePerTask || null),
            wageCurrency: jdPay.author.wagePerTask ? jdPay.author.wageCurrency : jd?.wageCurrency ?? jdPay.author.wageCurrency,
          })} onKeep={(proposal) => { setJdText(proposal); set({ jdGenerated: true }); }} />}
          {step === 4 && state.jdGenerated && template && (jdText || (!template.skills.length && !projectJds?.author)) && (
            <section aria-label="Job description text" className="mt-4 space-y-2 rounded-md border border-line p-4">
              {jdText?.proposalId && <p className="text-sm">AI draft kept. Save the project to keep this text in the draft.</p>}
              <JdTextFields value={jdText ?? { title: '', responsibilities: '' }}
                onChange={(text) => setJdText({ ...text, proposalId: jdText?.proposalId })} />
            </section>
          )}
          {step === 4 && state.jdGenerated && (
            <GeneratedJdPanel
              template={template}
              taskMode={state.taskMode}
              reviewRoute={state.reviewRoute}
              tptMinutes={num(state.tptMinutes)}
              filters={state.demographicFilters}
              attributes={attributes}
              projectId={projectId}
              jds={projectJds}
              onJdsChange={setProjectJds}
              pay={jdPay}
              onPayChange={setJdPay}
              showProblems={jdTried}
              customCriteria={state.projectDemographics}
              editedText={jdText}
              showManualText={!!template && !template.skills.length && !projectJds?.author}
            />
          )}
          {step === 4 && !state.jdGenerated && (
            <JobDescriptionStep
              jobDescriptions={jobDescriptions}
              selectedId={state.jobDescriptionId}
              onSelect={(jobDescriptionId) => set({ jobDescriptionId })}
              onCreated={(jd) => {
                setJobDescriptions((list) => [...list, jd]);
                set({ jobDescriptionId: jd.id });
              }}
            />
          )}

          {step === 5 && (
            <ReviewStep state={state} template={template} jd={jd} reviewerJd={projectJds?.reviewer ?? null} attributes={attributes} editedJd={state.jdGenerated ? jdText : null} />
          )}

          {step === 4 && jdTried && jdStepProblems().length > 0 && (
            <ul role="alert" className="mt-4 list-disc pl-5 text-sm text-error" data-jd-problems>
              {jdStepProblems().map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}

          {message && (
            <div role={message.kind === 'error' ? 'alert' : 'status'} className={`mt-6 rounded-md border p-3 text-sm ${message.kind === 'error' ? 'border-error' : 'border-success'}`}>
              <p className={message.kind === 'error' ? 'font-medium text-error' : 'text-success'}>{message.text}</p>
              {message.problems && (
                <ul className="mt-1 list-disc pl-5">
                  {message.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            {step > 0 && (
              <button type="button" onClick={() => setStep(step - 1)} className="btn btn-secondary">
                Back
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => void save()} className="btn btn-secondary disabled:opacity-60">
              Save as draft
            </button>
            {step < STEPS.length - 1 ? (
              <button
                type="button"
                onClick={() => {
                  // D10: the Job description step needs a wage (and a location unless remote) before moving on.
                  if (step === 4 && jdStepProblems().length) return setJdTried(true);
                  setJdTried(false);
                  setStep(step + 1);
                }}
                className="btn btn-primary"
              >
                Next
              </button>
            ) : (
              <button type="button" disabled={pending} onClick={submit} className="btn btn-primary disabled:opacity-60">
                {pending ? 'Submitting…' : 'Submit project'}
              </button>
            )}
          </div>
        </section>

        <FiguresPanel figures={figures} taskMode={state.taskMode} currency={jd?.wageCurrency ?? null} requiredSlots={coverage?.requiredSlots ?? null} />
      </div>
    </div>
  );
}

function CoverageQuotaEditor({
  template,
  state,
  set,
  requiredSlots,
}: {
  template: TemplateDto;
  state: WizardState;
  set: (p: Partial<WizardState>) => void;
  requiredSlots: number;
}) {
  const cov = effectiveCoverage(template, state.coverageQuotas);
  const sig = (tags: Record<string, string>) => JSON.stringify(Object.entries(tags).sort(([a], [b]) => a.localeCompare(b)));
  const setCell = (tags: Record<string, string>, quota: number) =>
    set({ coverageQuotas: { ...state.coverageQuotas, cells: [...state.coverageQuotas.cells.filter((c) => sig(c.tags) !== sig(tags)), { tags, quota }] } });
  const setEdge = (name: string, quota: number) =>
    set({ coverageQuotas: { ...state.coverageQuotas, edgeCases: [...state.coverageQuotas.edgeCases.filter((e) => e.name !== name), { name, quota }] } });
  const templateMin = (kind: 'cell' | 'edge', key: string) => {
    const base = effectiveCoverage(template, null);
    return kind === 'cell' ? (base.cells.find((c) => sig(c.tags) === key)?.quota ?? 1) : (base.edgeCases.find((e) => e.name === key)?.quota ?? 1);
  };
  return (
    <div className="rounded-md border border-line p-4">
      <h3 className="font-medium">Coverage quotas</h3>
      <p className="text-sm text-fg-muted">
        From the template. You can raise a quota but not go below the template minimum. Required slots: {requiredSlots}.
      </p>
      <ul className="mt-3 space-y-2 text-sm">
        {cov.cells.map((c) => (
          <li key={sig(c.tags)} className="flex items-center gap-3">
            <span className="flex-1">
              {Object.entries(c.tags).map(([k, v]) => `${k} = ${v}`).join(', ')} {c.required ? '' : <em className="text-fg-muted">(optional)</em>}
            </span>
            <input type="number" aria-label="Quota" min={templateMin('cell', sig(c.tags))} value={c.quota} onChange={(e) => setCell(c.tags, Number(e.target.value))} className="w-20 rounded-md border border-line bg-surface px-2 py-1" />
          </li>
        ))}
        {cov.edgeCases.map((e) => (
          <li key={e.name} className="flex items-center gap-3">
            <span className="flex-1">
              Edge case: {e.name} {e.required ? '' : <em className="text-fg-muted">(optional)</em>}
            </span>
            <input type="number" aria-label={`Quota for ${e.name}`} min={templateMin('edge', e.name)} value={e.quota} onChange={(ev) => setEdge(e.name, Number(ev.target.value))} className="w-20 rounded-md border border-line bg-surface px-2 py-1" />
          </li>
        ))}
      </ul>
    </div>
  );
}

function jdSummary(jd: JobDescriptionDto): string {
  const req = [jd.mandatorySkills.length ? `mandatory skills ${jd.mandatorySkills.join(', ')}` : '', jd.minExperienceYears ? `${jd.minExperienceYears}+ years` : '', jd.educationLevel ? educationLabel(jd.educationLevel) : '']
    .filter(Boolean)
    .join('; ');
  return `${jd.title}: ${jd.wagePerTask ? `${jd.wagePerTask} ${jd.wageCurrency} per task` : 'pay not set'}, ${jd.locationType.toLowerCase()}${jd.location ? `, ${jd.location}` : ''}${req ? ` (${req})` : ''}`;
}

export function ReviewStep({ state, template, jd, reviewerJd, attributes, editedJd }: { state: WizardState; template?: TemplateDto; jd: JobDescriptionDto | null; reviewerJd: JobDescriptionDto | null; attributes: DemographicAttributeDto[]; editedJd?: ProjectJdText | null }) {
  const label = (key: string) => attributes.find((a) => a.key === key)?.label ?? key;
  const rows: [string, React.ReactNode][] = [
    ['Template', template ? `${template.domainName} — ${template.workflowName} (v${template.version})` : '—'],
    ['Name', state.name || '—'],
    ['Test project', state.testOnly ? 'Yes: its exports are marked as test' : 'No'],
    ['Authoring experience', state.taskMode === 'AUTHORING' ? state.authoringExperience || 'Choose before saving' : 'Not applicable'],
    ['Review route', state.taskMode === 'AUTHORING' ? REVIEW_ROUTE_LABELS[state.reviewRoute] : 'Not applicable'],
    ['Dates', state.startDate && state.endDate ? `${state.startDate} to ${state.endDate}` : '—'],
    ['Mode', state.taskMode === 'AUTHORING' ? `Authoring: ${state.distinctTarget || '?'} distinct tasks, max ${state.maxPerExpert || '?'} per expert` : `Annotation: ${state.taskCount || '?'} tasks`],
    ['TPT', state.tptMinutes ? `${state.tptMinutes} minutes` : '—'],
    ['Demographics', [...state.demographicFilters.map((f) => `${label(f.attributeKey)} (${f.required ? 'required' : 'preferred'})`), ...(state.projectDemographics ?? []).map((f) => `${f.label} (${f.required ? 'required' : 'preferred'})`)].join(', ') || '—'],
    ['Job description', editedJd ? <><strong>{editedJd.title}</strong><p className="mt-1 whitespace-pre-wrap">{editedJd.responsibilities}</p></> : jd ? jdSummary(jd) : '—'],
    ...(state.taskMode === 'AUTHORING' && state.reviewRoute === 'SME_EXPERT_PM' ? ([['Reviewer job description', reviewerJd ? jdSummary(reviewerJd) : 'Created when you save the draft']] as [string, React.ReactNode][]) : []),
  ];
  return (
    <dl className="mt-4 card divide-y divide-line text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="grid gap-2 px-4 py-2 sm:grid-cols-[10rem_1fr]">
          <dt className="font-medium text-fg-muted">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * D-161: whether a project is a test project (rehearsals and checks) is chosen before the first save, which creates the
 * project; after that it is shown and never changed. A test project's exports carry test_only: true.
 */
export function TestProjectChoice({ testOnly, locked, onChange }: { testOnly: boolean; locked: boolean; onChange: (testOnly: boolean) => void }) {
  const effect = 'Its exports are marked as test: the RL Gym labels them TEST and never puts them on a leaderboard.';
  return (
    <fieldset className="space-y-2 rounded-md border border-line p-4 text-sm" data-test-project-choice>
      <legend className="px-1 font-medium">Test project</legend>
      {locked ? (
        <p>
          {testOnly ? `This is a test project, for rehearsals and checks only. ${effect}` : 'This is not a test project: its exports count as real results.'} This was set
          when the project was created and can’t be changed.
        </p>
      ) : (
        <label className="flex items-start gap-2">
          <input type="checkbox" name="testOnly" checked={testOnly} onChange={(e) => onChange(e.target.checked)} className="mt-1" />
          <span>
            This is a test project, for rehearsals and checks only. {effect} You can’t change this after you save the project.
          </span>
        </label>
      )}
    </fieldset>
  );
}
