import type { LangService } from '@attome/base';
import type { HealthCheckResponse } from '@attome/xrm/dashboard/data';
import { describe, expect, it } from 'vitest';

import { problemsOf } from './dashboard-problems';

const lang = { translate: (key: string) => key } as LangService;
const found = (part: Partial<HealthCheckResponse>) => ({ blocking: [], broken: [], warnings: [], ...part }) as unknown as HealthCheckResponse;
const one = (code: string, part: object = {}) => ({ code, message: `the server on ${code}`, page_id: null, widget_id: null, ...part }) as never;

describe('what the server finds in a dashboard', () => {
  it('is said in our own words, and in the server\'s where it knows something newer', () => {
    expect(problemsOf(found({ blocking: [one('missing_metric', { page_id: 'p1', widget_id: 'w1' })], warnings: [one('brand_new', { page_id: 'p1' })] }), lang)).toEqual([
      { blocks: true, words: 'dashboardForm.problems.missing_metric', page: 'p1', widget: 'w1' },
      { blocks: false, words: 'the server on brand_new', page: 'p1', widget: null },
    ]);
  });

  // regression: a broken link of a widget was listed twice, once as broken and once as in the way of publishing.
  it('is listed once, however many checks find it', () => {
    const broken = [{ widget_id: 'w1' }, { widget_id: 'w1' }, { widget_id: 'w2' }] as never;
    expect(problemsOf(found({ blocking: [one('broken_reference', { widget_id: 'w1' })], broken }), lang).map(({ widget }) => widget)).toEqual(['w1', 'w2']);
  });
});
