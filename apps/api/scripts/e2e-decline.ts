import { PrismaClient } from '@prisma/client';

const raw = process.env.E2E_DATABASE_URL;
if (!raw) throw new Error('Explicit isolated local E2E_DATABASE_URL required');
const url = new URL(raw);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.port || ['5432', '5442'].includes(url.port) || !['/praxis_test', '/praxis_e2e'].includes(url.pathname)) throw new Error('Use a separate local test database port');
const db = new PrismaClient({ datasources: { db: { url: raw } } });
try {
  const project = await db.project.findUniqueOrThrow({ where: { id: process.argv[2] } });
  const opportunity = await db.opportunity.findUniqueOrThrow({ where: { projectId: project.id } });
  const version = await db.opportunityVersion.findFirstOrThrow({ where: { opportunityId: opportunity.id }, orderBy: { version: 'desc' } });
  for (const declined of [true, false]) {
    const user = await db.smeUser.create({ data: { clientId: project.clientId, displayName: declined ? 'Synthetic declined expert' : 'Synthetic available expert' } });
    const candidate = await db.candidate.create({ data: { clientId: project.clientId, smeUserId: user.id, specialties: ['KYC'], jurisdictions: ['IN'], skills: ['KYC'] } });
    const enrollment = await db.enrollment.create({ data: { clientId: project.clientId, smeUserId: user.id, opportunityId: opportunity.id, opportunityVersionId: version.id } });
    await db.projectMatch.create({ data: { clientId: project.clientId, projectId: project.id, candidateId: candidate.id, rank: declined ? 1 : 2, score: 80, computedAt: new Date(), breakdown: { skills: 40, experience: 10, language: 15, availability: 15, preferredBonus: 0, preferredMet: [], preferredMissed: [] } } });
    if (declined) await db.smeAssignment.create({ data: { clientId: project.clientId, projectId: project.id, enrollmentId: enrollment.id, smeUserId: user.id, requirementsVersion: 1, qualificationSnapshot: {}, scope: {}, status: 'DECLINED', declineReason: 'Synthetic: not available this month', respondedAt: new Date() } });
  }
  console.log('Prepared synthetic staffing UI history; not eligibility or approval evidence');
} finally { await db.$disconnect(); }
