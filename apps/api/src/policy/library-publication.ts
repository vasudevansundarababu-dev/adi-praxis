import type { Prisma } from '@prisma/client';

/** Older published exports predate recording the author's seat. */
export const publishedLibrary = {
  OR: [{ publishedRole: null }, { publishedRole: { in: ['ADMIN', 'PM'] } }],
} satisfies Prisma.PolicyLibraryExportWhereInput;
