import { CoverageCheck } from '@praxis/shared';
import { StudioClient, studioConnected } from './studio-client';

/**
 * E-001 §4 / E-002 §5: Studio's coverage check (coverage-check.v1), which Authoring's Validate shows on needs and tasks.
 * Studio owns the endpoint (POST /api/v1/coverage-checks, Studio commits 547d1db, 61f3631, a957322): a read, same auth as
 * the inbox, one of environment_version_id or seed_family (Validate uses seed_family: the newest qualified version of the
 * data family), optional edge_cases and clauses. Without STUDIO_SEED_FAMILY, NotConnectedCoverageClient says so plainly.
 */
export interface CoverageRequest {
  template: { id: string; version: number };
  /** The environment the template runs in (execution.environments[0].environment_key), to pick the version checked against. */
  environment_key?: string | null;
  edge_case_tags: string[];
  /** The template's own edge-case entries for those tags (template.v1 edgeCase shape). */
  edge_cases?: Record<string, unknown>[];
  clauses: { clause_id: string; version: number; condition: unknown }[];
}
export type CoverageResult = { ok: true; result: CoverageCheck } | { ok: false; message: string };

export interface StudioCoverageClient {
  readonly connected: boolean;
  check(req: CoverageRequest): Promise<CoverageResult>;
}

export class NotConnectedCoverageClient implements StudioCoverageClient {
  readonly connected = false;
  async check(): Promise<CoverageResult> {
    return { ok: false, message: 'Coverage check not connected yet: Studio’s coverage endpoint is not available to Authoring. Validate again once it is.' };
  }
}

/** A fixed answer, for tests and local runs (validated against coverage-check.v1). */
export class FixedCoverageClient implements StudioCoverageClient {
  readonly connected = true;
  constructor(private readonly answer: unknown) {}
  async check(): Promise<CoverageResult> {
    const r = CoverageCheck.safeParse(this.answer);
    return r.success ? { ok: true, result: r.data } : { ok: false, message: 'Studio’s coverage answer did not match coverage-check.v1.' };
  }
}

/**
 * The environment version a template's checks run against (owner, 27 Nov 2026: Export validated KYC Judgment against
 * golden-kyc-openenv@12, because one data family served every template). STUDIO_COVERAGE_ENVIRONMENTS maps a
 * template's environment key to the version to check, as JSON (KYC Judgment: its test channel until the released key
 * exists); a template not in the map keeps the data family (STUDIO_SEED_FAMILY), so Golden KYC is unchanged.
 */
export const DEFAULT_COVERAGE_ENVIRONMENTS: Record<string, string> = { 'kyc-judgment-openenv': 'kyc-judgment-openenv-test@4' };
export function coverageEnvironments(raw: string | undefined | null): Record<string, string> {
  if (!raw?.trim()) return DEFAULT_COVERAGE_ENVIRONMENTS;
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.values(parsed).every((v) => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]*@[1-9][0-9]*$/.test(v))) throw new Error('STUDIO_COVERAGE_ENVIRONMENTS must be a JSON object of environment key → "key@version"');
  return parsed as Record<string, string>;
}
/** The template's environment key (its first environment), or null. */
export function templateEnvironmentKey(anvilSpec: unknown): string | null {
  const envs = (anvilSpec as { execution?: { environments?: { environment_key?: unknown }[] } } | null)?.execution?.environments;
  const k = Array.isArray(envs) ? envs[0]?.environment_key : undefined;
  return typeof k === 'string' && k ? k : null;
}

/** The live check: Studio's coverage endpoint through the Studio client: the template's environment version, else the data family. */
export class HttpCoverageClient implements StudioCoverageClient {
  readonly connected = true;
  constructor(private readonly studio: Pick<StudioClient, 'coverageCheck'>, private readonly seedFamily: string, private readonly environments: Record<string, string> = DEFAULT_COVERAGE_ENVIRONMENTS) {}
  /** What the check is run against: exactly one of environment_version_id and seed_family (Studio refuses both). */
  target(req: Pick<CoverageRequest, 'environment_key'>): { environment_version_id: string } | { seed_family: string } | null {
    const pinned = req.environment_key ? this.environments[req.environment_key] : undefined;
    if (pinned) return { environment_version_id: pinned };
    return this.seedFamily ? { seed_family: this.seedFamily } : null;
  }
  async check(req: CoverageRequest): Promise<CoverageResult> {
    const target = this.target(req);
    if (!target) return { ok: false, message: 'Coverage check not set up for this template’s environment yet. Validate again once it is.' };
    const body: Record<string, unknown> = { ...target, clauses: req.clauses };
    if (req.edge_cases?.length) body.edge_cases = req.edge_cases;
    const r = await this.studio.coverageCheck(body);
    if (!r.ok) return { ok: false, message: r.kind === 'unavailable' && r.httpStatus !== 404 ? `Studio could not run the coverage check just now (${r.message}). Try again.` : `Studio refused the coverage check: ${r.message}` };
    const parsed = CoverageCheck.safeParse(r.data);
    return parsed.success ? { ok: true, result: parsed.data } : { ok: false, message: 'Studio’s coverage answer did not match coverage-check.v1.' };
  }
}

/** The coverage client the app uses: a test double when given, else the live client when Studio and a data family are configured. */
export function coverageFromConfig(config: { STUDIO_API_URL: string; STUDIO_INBOX_KEY: string; STUDIO_TENANT_ID: string; STUDIO_ACTOR_ID: string; STUDIO_ACTOR_ROLES: string; STUDIO_SEED_FAMILY: string }, fetchImpl?: ConstructorParameters<typeof StudioClient>[1]): StudioCoverageClient | null {
  const st = { apiUrl: config.STUDIO_API_URL, key: config.STUDIO_INBOX_KEY, tenantId: config.STUDIO_TENANT_ID, actorId: config.STUDIO_ACTOR_ID, actorRoles: config.STUDIO_ACTOR_ROLES };
  const environments = coverageEnvironments((config as { STUDIO_COVERAGE_ENVIRONMENTS?: string }).STUDIO_COVERAGE_ENVIRONMENTS);
  return studioConnected(st) && (config.STUDIO_SEED_FAMILY || Object.keys(environments).length) ? new HttpCoverageClient(new StudioClient(st, fetchImpl), config.STUDIO_SEED_FAMILY, environments) : null;
}
