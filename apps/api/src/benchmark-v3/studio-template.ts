import { z } from 'zod';

const StudioTemplateV3 = z.object({
  requirement: z.object({
    utility_template: z.object({
      schema_version: z.literal('adi.utility.template.v3'),
      template_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    }),
  }),
});

/** The schema marker in Studio's P-02 requirement reference. */
export function studioTemplateV3Of(template: { anvilSpec: unknown }) {
  const result = StudioTemplateV3.safeParse(template.anvilSpec);
  return result.success ? result.data.requirement.utility_template : null;
}

export function isStudioTemplateV3(template: { anvilSpec: unknown }) {
  return studioTemplateV3Of(template) !== null;
}
