import { SectionsReadView as SharedSectionsReadView, type AgentViewContext } from '@praxis/shared/ui/sections-read-view';
import type { TemplateProfileV2 } from '@praxis/shared';
import { FieldValue } from './task-page';

/** E-021: the reviewer's read of a v2 task (the shared view, shared with the SME app's expert reviewer). */
export function SectionsReadView({ form, output, ctx }: { form: TemplateProfileV2; output: Record<string, unknown> | null; ctx?: AgentViewContext | null }) {
  return <SharedSectionsReadView form={form} output={output} ctx={ctx} FieldValue={FieldValue} />;
}
