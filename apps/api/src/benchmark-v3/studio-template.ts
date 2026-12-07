import { z } from 'zod';

const StudioTemplateV3 = z.object({
  requirement: z.object({
    utility_template: z.object({ schema_version: z.literal('adi.utility.template.v3') }),
  }),
});

/** The schema marker in Studio's P-02 requirement reference. */
export function isStudioTemplateV3(template: { anvilSpec: unknown }) {
  return StudioTemplateV3.safeParse(template.anvilSpec).success;
}
