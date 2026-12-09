import { randomBytes } from 'node:crypto';
import { jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import type { Db, Tx } from '../db';
import { createSourcedPerson, directAssign, sourcingProject } from '../forge/sourcing';
import { sha256 } from '../lib/crypto';
import { publishedLibrary } from '../policy/library-publication';
import type { AuditInput } from '../platform/audit';
import { anvilReadiness } from './anvil-templates';
import { accountForEmail, createPasswordToken, passwordMode } from '../forge/password';
import { forgeSettings } from '../forge/settings';
import { conflict, forbidden } from '../lib/errors';
import { runCommand } from '../platform/command';

const PATH = '/pilot/uc1/owner-password';
const HOST = '127.0.0.1:18242';
const TTL_MS = 10 * 60_000;
const Scope = z.object({
  client_id: z.string().uuid(),
  owner_user_id: z.string().uuid(),
  sme_user_id: z.string().uuid(),
  owner_email: z.string().email(),
  project_id: z.string().uuid(),
  task_id: z.string().uuid(),
  studio_template_version_id: z.string().uuid(),
  template_version: z.string().regex(/^[1-9][0-9]*$/),
  bundle_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  values_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  policy_library_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  expires_at: z.string().datetime(),
}).strict();
type Scope = z.infer<typeof Scope>;

export function pilotUc1OwnerPasswordScope(raw: string, appEnv: string, apiPort: number) {
  if (!raw) return null;
  if (appEnv !== 'local' || apiPort !== 18242) throw new Error('The UC1 owner password view is local pilot only.');
  return Scope.parse(JSON.parse(raw));
}

function assertRequest(req: FastifyRequest, scope: Scope) {
  if (req.headers.host !== HOST || req.ip !== '127.0.0.1'
    || req.actor?.clientId !== scope.client_id || req.actor.userId !== scope.owner_user_id
    || !req.actor.roles.includes('ADMIN') || Date.parse(scope.expires_at) <= Date.now()
    || (req.method === 'POST' && req.headers.origin !== `http://${HOST}`)) {
    throw forbidden('The UC1 owner password view is unavailable.');
  }
}

async function verifiedOwnerProject(db: Db | Tx, scope: Scope) {
  const { client_id: clientId, project_id: projectId, sme_user_id: smeUserId, owner_email: email } = scope;
  const [owner, sme, project, binding, values, policy, signIn] = await Promise.all([
    db.user.findFirst({ where: { id: scope.owner_user_id, clientId, email, status: 'ACTIVE', roles: { has: 'ADMIN' } }, select: { name: true } }),
    db.smeUser.findFirst({ where: { id: smeUserId, clientId, contactEmail: email, accountStatus: 'ACTIVE',
      identityStatus: 'VERIFIED', anonymizedAt: null }, select: { id: true } }),
    db.project.findFirst({ where: { id: projectId, clientId, status: 'ACTIVE', taskMode: 'AUTHORING', reviewRoute: 'SME_PM', testOnly: false },
      include: { template: { include: { studioRelease: true } } } }),
    projectBindingOf(db, projectId, clientId),
    db.projectValuesRevision.findFirst({ where: { clientId, projectId }, orderBy: { revision: 'desc' }, include: { approval: true } }),
    db.policyLibraryExport.findFirst({ where: { ...publishedLibrary, clientId, projectId }, orderBy: { revision: 'desc' } }),
    forgeSettings(db, clientId),
  ]);
  const release = project?.template.studioRelease;
  if (!owner || !sme || !project || !release || release.clientId !== clientId
    || release.templateKey !== 'aml-uc1' || release.templateVersion !== '3' || release.templateVersion !== scope.template_version
    || release.studioTemplateVersionId !== scope.studio_template_version_id || release.bundleSha256 !== scope.bundle_sha256
    || (binding && (binding.state !== 'qualified' || binding.templateId !== project.templateId || binding.bundleSha256 !== scope.bundle_sha256))
    || !passwordMode(signIn)) throw conflict('The released UC1 owner project and Online sign-in must be ready.');
  const qualification = await anvilReadiness(db, project.template);
  if (!qualification.anvilReady || qualification.versionHash !== release.templateSha256
    || values?.templateId !== project.templateId || values.revision !== 1 || values.sha256 !== scope.values_sha256
    || values.unmapped.length || jcsSha256(values.values) !== values.sha256
    || values.approval?.clientId !== clientId || values.approval.approvedById !== scope.owner_user_id
    || policy?.revision !== 1 || policy.bytesSha256 !== scope.policy_library_sha256 || sha256(policy.bytes) !== policy.bytesSha256) {
    throw conflict('The exact UC1 qualification and approved Values and policy revisions must be ready.');
  }
  return owner;
}

async function assignOwnerTask(tx: Tx, scope: Scope, actor: Actor, audit: (input: AuditInput) => Promise<void>, name: string) {
  const { client_id: clientId, project_id: projectId, sme_user_id: smeUserId, owner_email: email, task_id: taskId } = scope;
  const [tasks, slotCount, candidate, sourcing, credential] = await Promise.all([
    tx.taskInstance.findMany({ where: { clientId, projectId }, take: 2,
      select: { id: true, taskType: true, slotId: true, status: true, assignedToId: true, projectAssignment: true } }),
    tx.coverageSlot.count({ where: { projectId } }),
    tx.candidate.findUnique({ where: { smeUserId } }),
    tx.sourcedPerson.findFirst({ where: { clientId, projectId, emailNorm: email } }),
    tx.candidateCredential.findUnique({ where: { smeUserId }, select: { id: true } }),
  ]);
  if (credential) throw conflict('The owner already has a password. Go to SME sign-in.');
  if (slotCount || tasks.length > 1 || (candidate && (candidate.clientId !== clientId || candidate.deletedAt))) {
    throw conflict('The UC1 project or owner assignment changed; no task was provisioned.');
  }

  const [task] = tasks;
  if (task) {
    const assignment = task.projectAssignment;
    if (task.id !== taskId || task.taskType !== 'AUTHORING' || task.slotId !== null || task.status !== 'ASSIGNED'
      || !candidate || task.assignedToId !== candidate.id || assignment?.candidateId !== candidate.id
      || assignment.clientId !== clientId || assignment.projectId !== projectId || assignment.releasedAt
      || sourcing?.smeUserId !== smeUserId || sourcing.role !== 'SME' || !sourcing.assignedAt || sourcing.releasedAt) {
      throw conflict('The only existing UC1 task is not the authorized owner task.');
    }
  } else {
    if (sourcing) throw conflict('The owner email already has a different UC1 sourcing record.');
    const project = await sourcingProject(tx, actor, projectId);
    const [firstName = name, ...last] = name.trim().split(/\s+/);
    const sourced = await createSourcedPerson(tx, actor, project, { firstName, lastName: last.join(' '), email, role: 'SME' }, audit);
    await tx.sourcedPerson.update({ where: { id: sourced.id }, data: { smeUserId } });
    await tx.taskInstance.create({ data: { id: taskId, clientId, projectId, taskType: 'AUTHORING' } });
    // Use the normal direct assignment service, without the ordinary staffing route's per-slot materialization.
    await directAssign(tx, project, { sourcedPersonId: sourced.id, taskId }, actor, audit);
  }
  if (await accountForEmail(tx, clientId, email) !== smeUserId) throw conflict('The UC1 assigned email did not resolve to the owner.');
}

function passwordPage(nonce: string, taskId: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>UC1 SME password</title>
<h1>UC1 SME password</h1>
<p>Open the private setup to get your blank UC1 task and choose your SME password. The setup expires after ten minutes.</p>
<button id="open" type="button">Open private password setup</button>
<form id="password-form" hidden>
<label>New password <input id="password" type="password" autocomplete="new-password" required></label>
<button type="submit">Set password</button>
</form>
<p role="status" id="status"></p>
<p><a href="http://127.0.0.1:3101/sign-in">Sign in to the SME app</a>. Accept the contributor terms if prompted.</p>
<p><a href="http://127.0.0.1:3101/tasks/${taskId}">Open your UC1 task after signing in</a></p>
<script nonce="${nonce}">
const open = document.querySelector('#open');
const form = document.querySelector('#password-form');
const password = document.querySelector('#password');
const status = document.querySelector('#status');
let token;
async function post(url, body, headers = {}) {
  return fetch(url, { method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
open.addEventListener('click', async () => {
  open.disabled = true;
  try {
    const response = await post(location.pathname, {}, {'idempotency-key': crypto.randomUUID()});
    if (!response.ok) throw new Error();
    token = (await response.json()).token;
    if (!token) throw new Error();
    form.hidden = false;
    password.focus();
  } catch {
    status.textContent = 'Password setup is unavailable. If a setup was just opened, wait for it to expire and try again.';
  }
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!token) return;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    const response = await post('/api/v1/auth/password/set', { token, password: password.value });
    if (response.ok) {
      token = undefined;
      form.hidden = true;
      status.textContent = 'Password set. Sign in to the SME app and select your UC1 task from Home.';
    } else {
      const error = await response.json();
      if (error.error === 'WEAK_PASSWORD') status.textContent = error.message;
      else {
        token = undefined;
        form.hidden = true;
        status.textContent = 'The setup expired or was used. Reload to start again.';
      }
    }
  } catch {
    status.textContent = 'Password setup could not be completed. Try again.';
  } finally {
    password.value = '';
    submit.disabled = false;
  }
});
window.addEventListener('pagehide', () => { token = undefined; password.value = ''; });
</script></html>`;
}

export const pilotUc1OwnerPasswordRoutes: FastifyPluginAsyncZod<{
  db: Db;
  scope: Scope;
  resolveClientId: () => Promise<string>;
}> = async (app, { db, scope, resolveClientId }) => {
  const options = { config: { access: ['ADMIN'] as ['ADMIN'], rateLimit: { max: 12, timeWindow: '1 minute' } } };
  app.get(PATH, {
    ...options,
    schema: { hide: true, querystring: z.object({}).strict() },
  }, async (req, reply) => {
    assertRequest(req, scope);
    if (await resolveClientId() !== scope.client_id) throw forbidden('The UC1 owner password view is unavailable.');
    await verifiedOwnerProject(db, scope);
    const nonce = randomBytes(18).toString('base64');
    return reply.header('content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`)
      .type('text/html').send(passwordPage(nonce, scope.task_id));
  });

  app.post(PATH, {
    ...options,
    schema: { hide: true, querystring: z.object({}).strict(), body: z.object({}).strict() },
  }, async (req, reply) => {
    assertRequest(req, scope);
    if (await resolveClientId() !== scope.client_id) throw forbidden('The UC1 owner password view is unavailable.');
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${scope.project_id}::uuid AND client_id = ${scope.client_id}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM "SmeUser" WHERE id = ${scope.sme_user_id}::uuid AND client_id = ${scope.client_id}::uuid FOR UPDATE`;
      const owner = await verifiedOwnerProject(tx, scope);
      if (await tx.candidatePasswordToken.count({ where: { clientId: scope.client_id, smeUserId: scope.sme_user_id,
        usedAt: null, expiresAt: { gt: new Date() },
      } })) throw conflict('A password setup is already active. Let it expire before opening another.');
      await assignOwnerTask(tx, scope, actor, audit, owner.name);
      const expiresAt = new Date(Math.min(Date.now() + TTL_MS, Date.parse(scope.expires_at)));
      const { token } = await createPasswordToken(tx, { clientId: scope.client_id, smeUserId: scope.sme_user_id, purpose: 'set', expiresAt });
      await audit({ entityType: 'SmeUser', entityId: scope.sme_user_id, action: 'candidate.pilot_owner_password_issued',
        after: { family: 'aml-uc1', projectId: scope.project_id, taskId: scope.task_id, expiresAt: expiresAt.toISOString() },
      });
      return { status: 201, body: { token, task_id: scope.task_id }, replayBody: { issued: true, task_id: scope.task_id } };
    });
    return reply;
  });
};
