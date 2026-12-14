import { describe, expect, it } from 'vitest';
import { proposeJd, type ProjectJdWriter } from '../src/projects/jd-proposal';

const source = { procedure: { name: 'Level 2 investigation', steps: [] }, demographics: { taxonomy: [], project: [] }, project: {} } as never;
const writer = (raw: unknown): ProjectJdWriter => ({ model: 'fake', write: async () => raw });

describe('D-76: a model may return the responsibilities as a list of lines', () => {
  it('joins a list of lines into one text, one line each', async () => {
    const jd = await proposeJd(writer({ title: 'Level 2 investigator', responsibilities: [' Review the referral ', '', 'Decide the outcome'] }), source);
    expect(jd).toEqual({ title: 'Level 2 investigator', responsibilities: 'Review the referral\nDecide the outcome' });
  });
  it('keeps one text as it is', async () => {
    const jd = await proposeJd(writer({ title: 'T', responsibilities: 'Line one\nLine two' }), source);
    expect(jd.responsibilities).toBe('Line one\nLine two');
  });
  it('still refuses anything else', async () => {
    for (const raw of [{ title: 'T', responsibilities: ['ok', 3] }, { title: 'T', responsibilities: [] }, { title: 'T' }, { title: 'T', responsibilities: 'x', extra: 1 }, 'text', null]) {
      await expect(proposeJd(writer(raw), source)).rejects.toMatchObject({ statusCode: 502 });
    }
  });
});
