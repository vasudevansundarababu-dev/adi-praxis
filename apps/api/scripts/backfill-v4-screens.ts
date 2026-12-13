import { PrismaClient } from '@prisma/client';
import { storeDefaultScreens } from '../src/benchmark-v3/v4-screen-store';

const db = new PrismaClient();
try {
  const pins = await db.studioV4Release.findMany({
    where: { publication: { isNot: null } },
    include: { template: { select: { lineageId: true } } },
    orderBy: [{ clientId: 'asc' }, { studioTenant: 'asc' }, { templateKey: 'asc' }, { version: 'asc' }],
  });
  for (const pin of pins) {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`template:${pin.template.lineageId}`}))`;
      await storeDefaultScreens(tx, pin);
    });
  }
  console.log(`Processed ${pins.length} published Studio template versions.`);
} finally {
  await db.$disconnect();
}
