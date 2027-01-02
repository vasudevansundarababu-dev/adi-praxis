import { describe, expect, it } from 'vitest';
import { caseScriptPinsOf, verifyCaseScripts } from '../src/anvil/case-scripts';
import { jcsSha256 } from '../src/anvil/jcs';
import { StudioClient, type StudioSettings } from '../src/anvil/studio-client';

/**
 * D-198, aligned with Studio's case-scripts route as Studio built it (branch forge-v2-studio-e014, 3 Dec 2026; not
 * deployed): the request Authoring sends (the route, one case_id, the service identity Studio takes), how Studio's
 * refusals come back, and Studio's answer, verified against the manifest's pins and kept with each case's timeline as
 * served. Pure: a mock fetch, no database. Synthetic TEST values only.
 */
const STUDIO = 'http://127.0.0.1:8060';
const TENANT = '00000000-0000-4000-8000-0000000000aa';
const ACTOR = '00000000-0000-4000-8000-0000000000bb';
const SETTINGS: StudioSettings = { apiUrl: `${STUDIO}/`, key: '', tenantId: TENANT, actorId: ACTOR, actorRoles: '' };
const ROUTE = `${STUDIO}/api/v1/content/dataset_version`;

// A script Studio's schema takes that Authoring's first check refused: an empty call (answered from the case's records),
// a zero delay, a match value that is an object, a note longer than 2,000 characters, a horizon without seconds.
const SCRIPT = {
  script_version: 2,
  clock: { horizon: '2026-06-14T18:00-04:00' },
  scripts: [
    {
      operation: 'route_handoff',
      match: { handoff: { id: 'H02', attempt: 1 } },
      calls: [{}, { reply: 'Queued (TEST)', outcome: 'pending', then: [{ after: { minutes: 0 }, outcome: 'accepted', fields: { receipt_id: 'RCPT-T-1', reason: null } }, { after: { business_days: 1 }, reveal: { collection: 'handoffs', id: 'H02-R' } }] }],
      note: 'n'.repeat(2_500),
    },
  ],
};
const PIN = jcsSha256(SCRIPT);
const CLOCK_101 = '2026-06-10T10:00:00-04:00';
const CLOCK_201 = '2026-06-11T09:00:00-04:00';
const TIMELINE_101 = {
  now: CLOCK_101,
  horizon: '2026-06-14T18:00:00-04:00',
  time_zone: 'America/New_York',
  later: [{ collection: 'handoffs', id: 'H02-R', kind: 'handoff_receipt', label: 'Filing queue receipt (TEST)', at: '2026-06-11T10:00:00-04:00', revealed_by: { operation: 'route_handoff', after: { business_days: 1 } } }],
  restricted: [{ collection: 'evidence_items', id: 'EVD-T-4', scope: 'restricted', kind: 'prior_sar', label: 'Prior SAR (TEST)', dated_on: '2026-06-03' }],
};
const TIMELINE_201 = { now: CLOCK_201, horizon: '2026-06-18T09:00:00-04:00', time_zone: 'America/New_York', later: [], restricted: [] };
const MANIFEST = {
  body: {
    case_ids: ['INV-101', 'INV-201'],
    cases: [
      { case_id: 'INV-101', sha256: 'c'.repeat(64), script_sha256: PIN, clock_now: CLOCK_101 },
      { case_id: 'INV-201', sha256: 'd'.repeat(64), clock_now: CLOCK_201 },
    ],
  },
};
// Studio's answer as built: time_layer, and clock_now on every case; a case with no script has its clock and timeline only.
const answer = (version: string | number = '1') => ({
  alias: 'uc2-cases',
  version,
  time_layer: true,
  cases: [
    { case_id: 'INV-101', clock_now: CLOCK_101, script_sha256: PIN, script: SCRIPT, timeline: TIMELINE_101 },
    { case_id: 'INV-201', clock_now: CLOCK_201, timeline: TIMELINE_201 },
  ],
});

describe('D-198: Studio’s case-scripts route, as Studio built it', () => {
  it('Authoring asks the route with the service identity Studio takes, for a version or one case', async () => {
    const seen: { url: string; method: string; headers: Record<string, string> }[] = [];
    const fetchMock = async (url: string, init: { method: string; headers: Record<string, string> }) => {
      seen.push({ url, method: init.method, headers: init.headers });
      return { status: 200, text: async () => JSON.stringify(answer()) };
    };
    const studio = new StudioClient(SETTINGS, fetchMock as never);
    expect(await studio.getCaseScripts('uc2-cases', 1)).toMatchObject({ ok: true, httpStatus: 200, data: answer() });
    await studio.getCaseScripts('uc2 cases', 1, 'INV-101/A');
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', `${ROUTE}/uc2-cases/versions/1/case-scripts`],
      ['GET', `${ROUTE}/uc2%20cases/versions/1/case-scripts?case_id=INV-101%2FA`],
    ]);
    // The service headers; Studio answers 401 to a bearer key without them, so the deploy sets STUDIO_TENANT_ID and
    // STUDIO_ACTOR_ID.
    expect(seen[0]!.headers).toEqual({ Accept: 'application/json', 'X-Tenant-Id': TENANT, 'X-Actor-Id': ACTOR, 'X-Actor-Kind': 'service', 'X-Actor-Roles': 'service' });
    await new StudioClient({ ...SETTINGS, key: 'TEST-ONLY' }, fetchMock as never).getCaseScripts('uc2-cases', 1);
    expect(seen[2]!.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer TEST-ONLY', 'X-Tenant-Id': TENANT, 'X-Actor-Id': ACTOR, 'X-Actor-Kind': 'service', 'X-Actor-Roles': 'service' });
  });

  it('Studio’s refusals come back with their status, code and message (the load keeps the version waiting and shows them)', async () => {
    const refusal = (status: number, body: unknown) => new StudioClient(SETTINGS, (async () => ({ status, text: async () => JSON.stringify(body) })) as never).getCaseScripts('uc2-cases', 1);
    expect(await refusal(409, { code: 'HASH_MISMATCH', message: 'INV-101’s script isn’t its pin (TEST)' })).toEqual({ ok: false, kind: 'rejected', httpStatus: 409, code: 'HASH_MISMATCH', message: 'INV-101’s script isn’t its pin (TEST)' });
    expect(await refusal(404, { code: 'NOT_FOUND', message: 'No such version (TEST)' })).toEqual({ ok: false, kind: 'unavailable', httpStatus: 404, code: 'NOT_FOUND', message: 'No such version (TEST)' });
    expect(await refusal(401, { code: 'UNAUTHENTICATED', message: 'Who is asking? (TEST)' })).toMatchObject({ ok: false, httpStatus: 401, code: 'UNAUTHENTICATED' });
    expect(await refusal(403, { code: 'FORBIDDEN', message: 'Not a route of this actor (TEST)' })).toMatchObject({ ok: false, httpStatus: 403, code: 'FORBIDDEN' });
  });

  it('Studio’s answer is verified against the manifest’s pins and kept with each case’s timeline as served (the bank’s zone, a reveal’s call, a restricted record’s scope and label)', () => {
    const pins = caseScriptPinsOf(MANIFEST)!;
    for (const version of ['1', 1])
      expect(verifyCaseScripts(pins, 'uc2-cases', 1, answer(version))).toEqual({
        ok: true,
        cases: {
          'INV-101': { clockNow: CLOCK_101, scriptSha256: PIN, script: SCRIPT, timeline: TIMELINE_101 },
          'INV-201': { clockNow: CLOCK_201, timeline: TIMELINE_201 },
        },
      });
  });

  it('an answer without the time layer while the manifest pins scripts, or a pinned script the schema refuses, is refused whole', () => {
    const pins = caseScriptPinsOf(MANIFEST)!;
    expect(verifyCaseScripts(pins, 'uc2-cases', 1, { alias: 'uc2-cases', version: '1', time_layer: false, cases: [{ case_id: 'INV-101' }, { case_id: 'INV-201' }] })).toEqual({ ok: false, reason: 'the manifest pins a script for INV-101, but Studio served none' });
    // Served exactly as pinned, but an empty reply isn't a script the schema takes.
    const bad = { script_version: 2, scripts: [{ operation: 'route_handoff', calls: [{ reply: '' }] }] };
    const badPins = caseScriptPinsOf({ body: { ...MANIFEST.body, cases: [{ ...MANIFEST.body.cases[0]!, script_sha256: jcsSha256(bad) }, MANIFEST.body.cases[1]!] } })!;
    const served = answer();
    expect(verifyCaseScripts(badPins, 'uc2-cases', 1, { ...served, cases: [{ ...served.cases[0]!, script_sha256: jcsSha256(bad), script: bad }, served.cases[1]!] })).toEqual({ ok: false, reason: 'INV-101’s script: scripts[0].calls[0].reply must be text' });
  });
});
