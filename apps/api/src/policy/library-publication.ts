import type { Prisma } from '@prisma/client';
import type { Tx } from '../db';
import { conflict } from '../lib/errors';

export const RULE_CORRECTION_ORIGIN = 'rule_correction';

export async function requireNoPendingCorrection(tx: Tx, projectId: string, digest?: string) {
  const held = await tx.policyRuleCorrection.findFirst({
    where: { projectId, ...(digest ? { sha256: { not: digest } } : {}), receipt: { path: ['state'], equals: 'pending' } },
    select: { sha256: true },
  });
  if (held) throw conflict(`Retry pending rule correction ${held.sha256} before publishing another set or library revision.`);
}

/** Older published exports predate recording the author's seat. */
export const publishedLibrary = {
  OR: [{ publishedRole: null }, { publishedRole: { in: ['ADMIN', 'PM'] } }],
} satisfies Prisma.PolicyLibraryExportWhereInput;
