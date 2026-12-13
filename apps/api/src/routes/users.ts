import type { User } from '@prisma/client';
import { CreateUserRequest, InternalUserDto, UpdateUserRolesRequest, UpdateUserStatusRequest, UserWithTemporaryPasswordDto } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { generateTemporaryPassword, hashPassword } from '../auth/password';
import { consoleRoles, revokeAllUserSessions } from '../auth/sessions';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { PageInfoFields, PagedQuery, pageArgs, type IdSearch } from '../lib/paging';

export const toUserDto = (u: User): z.infer<typeof InternalUserDto> => ({
  id: u.id,
  email: u.email,
  name: u.name,
  roles: u.roles,
  status: u.status,
  clientId: u.clientId,
  mustChangePassword: u.mustChangePassword,
  lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
});

const IdParams = z.object({ id: z.string().uuid() });
const ADMIN = ['ADMIN'] as const;

/** Admin: manage internal users and roles (SPEC: Personas and roles). */
export const userRoutes: FastifyPluginAsyncZod<{ db: Db; search?: IdSearch }> = async (app, { db, search }) => {
  // D24: optional `page` / `pageSize` and `q` (the console search); every user without `page`.
  app.get(
    '/users',
    {
      config: { access: ADMIN },
      schema: { tags: ['users'], querystring: PagedQuery, response: { 200: z.object({ items: z.array(InternalUserDto), ...PageInfoFields }) } },
    },
    async (req) => {
      const q = req.query.q?.trim();
      const ids = q && search ? await search(req.actor!, 'users', q) : null;
      const where = { clientId: req.actor!.clientId, ...(ids ? { id: { in: ids } } : {}) };
      const { skip, take, info } = pageArgs(req.query, req.query.page ? await db.user.count({ where }) : 0);
      const users = await db.user.findMany({ where, orderBy: [{ email: 'asc' }, { id: 'asc' }], skip, take });
      return { items: users.map(toUserDto), ...info };
    },
  );

  app.post(
    '/users',
    {
      config: { access: ADMIN },
      schema: { tags: ['users'], body: CreateUserRequest, response: { 201: UserWithTemporaryPasswordDto } },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const existing = await tx.user.findUnique({ where: { email: req.body.email } });
        if (existing) throw conflict('A user with this email already exists');
        if (actor.consoleOidc && (req.body.password || consoleRoles(req.body.roles).length !== req.body.roles.length)) {
          throw badRequest('Keycloak users can be Authoring Admins or PMs. Set passwords in Keycloak.');
        }
        // The marker has no password representation. Keycloak authenticates these accounts.
        const temporaryPassword = actor.consoleOidc || req.body.password ? undefined : generateTemporaryPassword();
        const user = await tx.user.create({
          data: {
            clientId: actor.clientId,
            email: req.body.email,
            name: req.body.name,
            roles: req.body.roles,
            passwordHash: actor.consoleOidc ? '!' : await hashPassword(req.body.password ?? temporaryPassword!),
            mustChangePassword: !actor.consoleOidc && req.body.requirePasswordChange,
          },
        });
        const after = toUserDto(user);
        await audit({ entityType: 'User', entityId: user.id, action: 'user.created', after });
        await emit({ name: 'user.created', aggregateType: 'User', aggregateId: user.id, payload: { userId: user.id } });
        // A replayed request never shows the password again.
        return { status: 201, body: { ...after, temporaryPassword }, replayBody: after };
      });
      return reply;
    },
  );

  app.patch(
    '/users/:id/roles',
    {
      config: { access: ADMIN },
      schema: { tags: ['users'], params: IdParams, body: UpdateUserRolesRequest, response: { 200: InternalUserDto } },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const before = await tx.user.findFirst({ where: { id: req.params.id, clientId: actor.clientId } });
        if (!before) throw notFound('User not found');
        const roles = [...new Set(req.body.roles)];
        if (actor.consoleOidc && consoleRoles(roles).length !== roles.length) {
          throw badRequest('Keycloak users can be Authoring Admins or PMs.');
        }
        // Never leave the client without an Admin: you cannot remove your own Admin role (another Admin can).
        if (before.id === actor.userId && before.roles.includes('ADMIN') && !roles.includes('ADMIN')) {
          throw conflict('You cannot remove your own Admin role. Ask another Admin.');
        }
        const user = await tx.user.update({ where: { id: before.id }, data: { roles } });
        await audit({
          entityType: 'User',
          entityId: user.id,
          action: 'user.roles_changed',
          before: { roles: before.roles },
          after: { roles: user.roles },
        });
        await emit({
          name: 'user.roles_changed',
          aggregateType: 'User',
          aggregateId: user.id,
          payload: { userId: user.id, roles: user.roles },
        });
        return { status: 200, body: toUserDto(user) };
      });
      return reply;
    },
  );

  app.patch(
    '/users/:id/status',
    {
      config: { access: ADMIN },
      schema: { tags: ['users'], params: IdParams, body: UpdateUserStatusRequest, response: { 200: InternalUserDto } },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const before = await tx.user.findFirst({ where: { id: req.params.id, clientId: actor.clientId } });
        if (!before) throw notFound('User not found');
        if (before.id === actor.userId && req.body.status === 'DISABLED') {
          throw conflict('You cannot disable your own account');
        }
        const user = await tx.user.update({ where: { id: before.id }, data: { status: req.body.status } });
        await audit({
          entityType: 'User',
          entityId: user.id,
          action: 'user.status_changed',
          before: { status: before.status },
          after: { status: user.status },
        });
        await emit({
          name: 'user.status_changed',
          aggregateType: 'User',
          aggregateId: user.id,
          payload: { userId: user.id, status: user.status },
        });
        return { status: 200, body: toUserDto(user) };
      });
      // Disabling signs the user out everywhere.
      if (req.body.status === 'DISABLED') await revokeAllUserSessions(db, req.params.id);
      return reply;
    },
  );

  app.post(
    '/users/:id/password-reset',
    {
      config: { access: ADMIN },
      schema: { tags: ['users'], params: IdParams, response: { 200: UserWithTemporaryPasswordDto } },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const before = await tx.user.findFirst({ where: { id: req.params.id, clientId: actor.clientId } });
        if (!before) throw notFound('User not found');
        if (before.id === actor.userId) throw conflict('Use "Change password" to change your own password.');
        const temporaryPassword = generateTemporaryPassword();
        const user = await tx.user.update({ where: { id: before.id }, data: { passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true } });
        // Signed out everywhere in the same transaction, before the response: whoever had the old password loses access at once.
        await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
        // The secret itself is never written to the audit log or the event.
        await audit({ entityType: 'User', entityId: user.id, action: 'user.password_reset', after: { mustChangePassword: true } });
        await emit({ name: 'user.password_reset', aggregateType: 'User', aggregateId: user.id, payload: { userId: user.id } });
        return { status: 200, body: { ...toUserDto(user), temporaryPassword }, replayBody: toUserDto(user) };
      });
      return reply;
    },
  );
};
