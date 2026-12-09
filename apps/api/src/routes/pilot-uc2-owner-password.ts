import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import type { Db, Tx } from '../db';
import { accountForEmail, createPasswordToken, passwordMode } from '../forge/password';
import { forgeSettings } from '../forge/settings';
import { conflict, forbidden } from '../lib/errors';
import { runCommand } from '../platform/command';

const PATH = '/pilot/uc2/owner-password';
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
  expires_at: z.string().datetime(),
}).strict();
type Scope = z.infer<typeof Scope>;

export function pilotUc2OwnerPasswordScope(raw: string, appEnv: string, apiPort: number) {
  if (!raw) return null;
  if (appEnv !== 'local' || apiPort !== 18242) throw new Error('The UC2 owner password view is local pilot only.');
  return Scope.parse(JSON.parse(raw));
}

function assertRequest(req: FastifyRequest, scope: Scope) {
  if (req.headers.host !== HOST || req.ip !== '127.0.0.1'
    || req.actor?.clientId !== scope.client_id || req.actor.userId !== scope.owner_user_id
    || !req.actor.roles.includes('ADMIN') || Date.parse(scope.expires_at) <= Date.now()
    || (req.method === 'POST' && req.headers.origin !== `http://${HOST}`)) {
    throw forbidden('The UC2 owner password view is unavailable.');
  }
}

async function assertAssignment(db: Db | Tx, scope: Scope) {
  const { client_id: clientId, project_id: projectId, sme_user_id: smeUserId, owner_email: email } = scope;
  const [owner, task, binding, person, credential, signIn] = await Promise.all([
    db.user.findFirst({ where: { id: scope.owner_user_id, clientId, email, status: 'ACTIVE', roles: { has: 'ADMIN' } }, select: { id: true } }),
    db.taskInstance.findFirst({
      where: { id: scope.task_id, clientId, projectId, taskType: 'AUTHORING', status: 'ASSIGNED', slotId: null,
        project: { clientId, status: 'DRAFT', testOnly: false },
        assignedTo: { clientId, smeUserId, deletedAt: null, smeUser: {
          clientId, contactEmail: email, accountStatus: 'ACTIVE', identityStatus: 'VERIFIED', anonymizedAt: null,
        } },
      },
      select: { input: true, project: { select: { templateId: true } } },
    }),
    projectBindingOf(db, projectId, clientId),
    db.sourcedPerson.findFirst({
      where: { clientId, projectId, smeUserId, emailNorm: email, role: 'SME', assignedAt: { not: null }, releasedAt: null },
      select: { id: true },
    }),
    db.candidateCredential.findUnique({ where: { smeUserId }, select: { id: true } }),
    forgeSettings(db, clientId),
  ]);
  const scopedInput = z.object({ studio_review_bundle_sha256: z.string(), studio_review_binding_id: z.string() }).safeParse(task?.input);
  if (!owner || !task || !person || credential || !passwordMode(signIn) || !scopedInput.success
    || binding?.state !== 'review_only' || binding.templateId !== task.project.templateId
    || binding.bundleSha256 !== scope.bundle_sha256 || binding.smeUserIds.length !== 1 || binding.smeUserIds[0] !== smeUserId
    || scopedInput.data.studio_review_binding_id !== binding.id || scopedInput.data.studio_review_bundle_sha256 !== scope.bundle_sha256) {
    throw conflict('The exact UC2 owner assignment and Online sign-in must be ready before password setup.');
  }
  const release = await db.studioTemplateRelease.findFirst({
    where: { templateId: binding.templateId, clientId, studioTemplateVersionId: scope.studio_template_version_id,
      templateKey: 'aml-uc2', templateVersion: scope.template_version, bundleSha256: scope.bundle_sha256 },
    select: { templateId: true },
  });
  if (!release || await accountForEmail(db, clientId, email) !== smeUserId) {
    throw conflict('The exact UC2 template and assigned email must match.');
  }
}

function passwordPage(nonce: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>UC2 SME password</title>
<h1>UC2 SME password</h1>
<p>Open the private setup, then choose a password. The setup expires after ten minutes.</p>
<button id="open" type="button">Open private password setup</button>
<form id="password-form" hidden>
<label>New password <input id="password" type="password" autocomplete="new-password" required></label>
<button type="submit">Set password</button>
</form>
<p role="status" id="status"></p>
<a href="http://127.0.0.1:3101/sign-in">Open SME sign-in</a>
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
      status.textContent = 'Password set. Open the SME sign-in page to continue.';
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

export const pilotUc2OwnerPasswordRoutes: FastifyPluginAsyncZod<{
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
    if (await resolveClientId() !== scope.client_id) throw forbidden('The UC2 owner password view is unavailable.');
    await assertAssignment(db, scope);
    const nonce = randomBytes(18).toString('base64');
    return reply.header('content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`)
      .type('text/html').send(passwordPage(nonce));
  });

  app.post(PATH, {
    ...options,
    schema: { hide: true, querystring: z.object({}).strict(), body: z.object({}).strict() },
  }, async (req, reply) => {
    assertRequest(req, scope);
    if (await resolveClientId() !== scope.client_id) throw forbidden('The UC2 owner password view is unavailable.');
    await runCommand(db, req, reply, async ({ tx, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "SmeUser" WHERE id = ${scope.sme_user_id}::uuid FOR UPDATE`;
      await assertAssignment(tx, scope);
      if (await tx.candidatePasswordToken.count({ where: { clientId: scope.client_id, smeUserId: scope.sme_user_id,
        usedAt: null, expiresAt: { gt: new Date() },
      } })) throw conflict('A password setup is already active. Let it expire before opening another.');
      const expiresAt = new Date(Math.min(Date.now() + TTL_MS, Date.parse(scope.expires_at)));
      const { token } = await createPasswordToken(tx, { clientId: scope.client_id, smeUserId: scope.sme_user_id, purpose: 'set', expiresAt });
      await audit({ entityType: 'SmeUser', entityId: scope.sme_user_id, action: 'candidate.pilot_owner_password_issued',
        after: { family: 'aml-uc2', projectId: scope.project_id, taskId: scope.task_id, expiresAt: expiresAt.toISOString() },
      });
      return { status: 201, body: { token }, replayBody: { issued: true } };
    });
    return reply;
  });
};
