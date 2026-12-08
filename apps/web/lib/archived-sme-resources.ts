import { TEMPLATE_INSTRUCTIONS } from '@praxis/shared';

export const knownTemplateId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normalizeName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export function archivedSmeResources(workflow: string) {
  const template = TEMPLATE_INSTRUCTIONS.find((guide) => normalizeName(guide.name) === normalizeName(workflow));
  const instructions = template ? [{ file: `${template.slug}-instructions.pdf`, label: 'Template instructions (PDF)', type: 'application/pdf' }] : [];
  return [
    ...instructions,
    { file: 'ADI-Praxis-Expert-Guide.pdf', label: 'Expert guide (PDF)', type: 'application/pdf' },
    { file: '07-expert-sme.mp4', label: 'Expert walkthrough (video)', type: 'video/mp4' },
  ];
}
