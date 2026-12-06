/**
 * The project id the RL Gym knows a project by: `prj_` and the UUID's 32 hex digits. Exports, run reviews and content
 * ids name the same id, and `projectIdFromRlGym` turns it into the UUID again. (A small module of its own so the
 * approval path can use it without importing the export.)
 */
export const rlgymProjectId = (uuid: string) => `prj_${uuid.toLowerCase().replace(/-/g, '')}`;
export function projectIdFromRlGym(id: string): string | null {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase();
  const m = /^prj_([0-9a-f]{32})$/.exec(id);
  return m ? m[1]!.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;
}
