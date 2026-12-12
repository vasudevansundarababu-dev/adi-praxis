/**
 * THE ONE FILE that says what the renderer reads. It follows the screen definition as described in plain words in
 * checkpoints/CHECKPOINT-02-shared-contracts-in-plain-words.md, section 3. The schema itself belongs to task C1;
 * when C1's schema exists, this file is swapped for it (or made to re-export it) and nothing else changes.
 */
import type { FieldKind } from '../controls/control-for';

/** A field as the template declares it: its id, its kind, whether required, its choices. Never how it looks. */
export interface TemplateField {
  id: string;
  kind: FieldKind | (string & {});
  required?: boolean;
  /** For "one of a list" and "several of a list". */
  choices?: Array<{ value: string; label: string }>;
  /** The template's default for "one of a list", when it gives one. */
  defaultValue?: string;
  /** For a number. */
  unit?: string;
  min?: number;
  max?: number;
  decimals?: boolean;
  /** For text: the most characters. */
  limit?: number;
  /** For a date: the earliest and latest allowed. */
  earliest?: string;
  latest?: string;
  /** For a record with parts, and for each row of a list of values. */
  parts?: TemplateField[];
}

/** Where one field sits and what it is called. Named by the field's id in the template. */
export interface PlacedField {
  fieldId: string;
  /** The tab it is on. */
  tab: string;
  order: number;
  label: string;
  help?: string;
  examples?: string[];
  /** For a record or a list: the label and help of each part, by the part's id. */
  parts?: Record<string, { label: string; help?: string; examples?: string[] }>;
}

export interface ScreenTab {
  id: string;
  label: string;
  /** One line under the tabs saying what to do on this tab. */
  line: string;
  /** The tab group it sits in, where the screen has groups. */
  group?: string;
}

export interface ScreenDefinition {
  /** Which template and template version it fits. */
  template: { id: string; version: string };
  /** Which screen it is for. */
  screen: 'sme_task' | 'project_setup';
  /** Its own version. Changing it never makes a new template version. */
  version: string;
  /** Whether it is the default built by fixed rules. */
  isDefault: boolean;
  /** Who approved it and when. Absent on the default. */
  approvedBy?: string;
  approvedAt?: string;
  title: string;
  tabs: ScreenTab[];
  fields: PlacedField[];
}

/** The project's wording, beside the definition: for a field, its label, help text, examples and placeholder text. Nothing else. */
export type ProjectWording = Record<string, { label?: string; help?: string; examples?: string[]; placeholder?: string }>;

/** What a person entered, stored against the field's id, never against its position. */
export type Entered = Record<string, unknown>;
