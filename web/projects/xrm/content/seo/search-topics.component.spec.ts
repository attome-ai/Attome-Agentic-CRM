import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { SearchTopicsComponent } from './search-topics.component';

const TOPICS = [
  { id: 't1', name: 'Prices', language: 'en', pillar_page_ref: 'p1', row_version: 3 }, { id: 't2', name: 'Delivery', language: 'ar-SA', pillar_page_ref: null, row_version: 1 },
];
const RULES = 'User-agent: *\nDisallow: /old';

describe('search topics (E13-T12)', () => {
  const setUp = (answers: Record<string, unknown> = {}) => adminPage('/api/v1/admin/content/', {
    'seo/topics': TOPICS, spaces: [{ id: 's1', name: 'Website', domain: 'www.example.com' }, { id: 's2', name: 'Help', domain: null }],
    pages: [{ id: 'p1', title: 'What it costs', url_path: '/prices' }], 'sites/www.example.com/robots': { site_key: 'www.example.com', body: RULES, served: `${RULES}\nDisallow: /portal/` },
    ...answers,
  });
  const open = () => openInTest(SearchTopicsComponent);

  // regression: a topic only said that it "has a pillar page", and could not be changed.
  it('lists each topic with its language and its main page by name', async () => {
    setUp();
    const page = await open();
    expect(page.rows('topics').map(row => row.replace(/searchTopics.*/, ''))).toEqual(['DeliveryArabic (Saudi Arabia)—', 'PricesEnglishWhat it costs']);
    expect(page.find('[data-testid="topics"] tbody a').getAttribute('href')).toBe('/xrm/admin/content/pages/p1');
  });

  it('changes a topic with the version it read, and keeps a language the list does not offer', async () => {
    const { sent } = setUp();
    const page = await open();
    await page.press('[data-edit="t2"]');
    expect(page.find<HTMLSelectElement>('[data-topic="language"]').value).toBe('ar-SA');
    await page.type('[data-topic="name"]', 'Delivery times');
    await page.choose('topic-page', 'p1');
    await page.submit('#topic');
    expect(sent).toEqual([['put', 'seo/topics/t2', { name: 'Delivery times', language: 'ar-SA', pillar_page_ref: 'p1' }, { ifMatch: 1 }]]);
    expect(page.has('[data-testid="topic"]')).toBe(false);
    expect(page.text('[data-done]')).toBe('searchTopics.saved Delivery times');
  });

  it('starts with a first topic', async () => {
    const { sent } = setUp({ 'seo/topics': [] });
    const page = await open();
    await page.press('[data-new-topic]');
    await page.submit('#topic');
    expect(sent).toEqual([]);
    await page.type('[data-topic="name"]', 'Prices');
    await page.submit('#topic');
    expect(sent).toEqual([['post', 'seo/topics', { name: 'Prices', language: 'en', pillar_page_ref: null }]]);
  });

  it('deletes a topic only after a question', async () => {
    const { sent, confirm } = setUp();
    confirm.mockResolvedValueOnce(false);
    const page = await open();
    const remove = async () => { await page.press('[data-testid="topics"] base-menu button'); await page.press('[data-delete="t1"]'); };
    await remove();
    expect(sent).toEqual([]);
    await remove();
    expect(sent).toEqual([['delete', 'seo/topics/t1']]);
  });

  // regression: the file of a site opened only after its "site key" was typed.
  it('shows the rules of the first site, and saves them after a question', async () => {
    const { sent, confirm } = setUp();
    const page = await open();
    expect(page.find<HTMLTextAreaElement>('[data-robots="body"]').value).toBe(RULES);
    expect(page.text('[data-robots="served"]')).toContain('/portal/');
    await page.type('[data-robots="body"]', `${RULES}\nDisallow: /tmp`);
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    await page.press('[data-robots="save"]');
    expect(confirm.mock.lastCall?.[0]).toMatchObject({ title: 'searchTopics.robots.ask www.example.com', message: 'searchTopics.robots.askText 1 0' });
    expect(sent).toEqual([['put', 'sites/www.example.com/robots', { body: `${RULES}\nDisallow: /tmp` }]]);
  });

  // negative: something that is no site is not asked for.
  it('says when a site is not the name of one', async () => {
    const { asked } = setUp();
    const page = await open();
    const before = asked.length;
    await page.type('[data-testid="robots-site"]', 'my shop!');
    page.find('[data-testid="robots-site"]').dispatchEvent(new Event('blur'));
    await page.settle();
    expect(page.text('[data-testid="robots"] .field-error')).toBe('searchTopics.robots.notASite');
    expect(asked.length).toBe(before);
  });
});
