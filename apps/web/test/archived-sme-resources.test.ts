import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '../app/(console)/templates/[id]/archived/[file]/route';

const { currentUser, template, readiness } = vi.hoisted(() => ({
  currentUser: vi.fn(), template: vi.fn(), readiness: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ getCurrentUser: currentUser, apiGet: readiness }));
vi.mock('@/lib/mc/server', () => ({ mcServer: { template } }));

const id = '00000000-0000-0000-0000-000000000001';
const file = 'kyc-onboarding-and-refresh-instructions.pdf';
const workflowName = 'KYC Onboarding and Refresh';
const request = (asset = file) => GET(new Request('http://127.0.0.1'), { params: Promise.resolve({ id, file: asset }) });

beforeEach(() => {
  vi.clearAllMocks();
  currentUser.mockResolvedValue({ roles: ['PM'] });
  template.mockResolvedValue({ status: 200, data: { status: 'ARCHIVED', workflowName } });
  readiness.mockResolvedValue({ status: 200, data: { ready: false } });
});

it('REQ-O4 limits original SME asset bytes to the authorized archived legacy template', async () => {
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/pdf');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  expect(sha(Buffer.from(await response.arrayBuffer()))).toBe(sha(readFileSync(
    new URL(`../tutorials/archived-sme/${file}`, import.meta.url),
  )));
  expect((await request('../ADI-Praxis-Expert-Guide.pdf')).status).toBe(404);
  expect((await request('aml-transaction-monitoring-alerts-instructions.pdf')).status).toBe(404);
});

it('REQ-O4 refuses archived SME resources on active, Studio, unavailable, foreign and anonymous template reads', async () => {
  template.mockResolvedValueOnce({ status: 200, data: { status: 'PUBLISHED', workflowName } });
  expect((await request()).status).toBe(404);
  readiness.mockResolvedValueOnce({ status: 200, data: { studioRelease: { key: 'fixture' } } });
  expect((await request()).status).toBe(404);
  readiness.mockResolvedValueOnce({ status: 503, data: null });
  expect((await request()).status).toBe(404);
  template.mockResolvedValueOnce({ status: 404, data: null });
  expect((await request()).status).toBe(404);
  const priorReads = template.mock.calls.length;
  currentUser.mockResolvedValueOnce(null);
  expect((await request()).status).toBe(404);
  expect(template).toHaveBeenCalledTimes(priorReads);
});
