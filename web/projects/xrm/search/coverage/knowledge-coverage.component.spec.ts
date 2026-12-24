import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { CollectionCoverage } from '../services/knowledge.service';
import { KnowledgeCoverageComponent } from './knowledge-coverage.component';

const SOURCE: CollectionCoverage = {
  collection_id: 'c1', name: 'Policies', items_total: 25, items_published: 21, items_draft: 3, items_expired: 1, chunks: 77, last_indexed_at: '2026-12-20T10:00:00Z', chunks_embedded: 72, embedding_backlog: 5,
};

describe('knowledge coverage', () => {
  const setUp = (sources: CollectionCoverage[], indexer: object, holds = true) => adminPage('/api/v1/admin/knowledge/', {
    coverage: { items: sources, total: sources.length, page: 1, page_size: 100 }, 'coverage/indexer': indexer,
  }, { holds: () => holds });
  const headings = (page: HTMLElement) => [...page.querySelectorAll('[data-testid="coverage"] thead th')].map(one => one.textContent?.trim());

  it('shows what each source holds, and leads to it and its drafts', async () => {
    setUp([SOURCE], { drain_last_advanced_at: '2026-12-20T10:00:00Z', embedding_model: 'bge-m3' });
    const page = await openInTest(KnowledgeCoverageComponent);
    expect(page.text('[data-testid="indexer"]')).toContain('bge-m3');
    expect(page.rows('coverage')[0]).toContain('Policies2131775');
    expect([...page.page.querySelectorAll('[data-testid="coverage"] tbody a')].map(one => one.getAttribute('href'))).toEqual(['/xrm/entity/knowledge_data_source/form?id=c1', '/xrm/admin/knowledge/drafts']);
  });

  it('says that nothing is found by meaning, instead of a zero, without a model', async () => {
    setUp([{ ...SOURCE, chunks_embedded: null, embedding_backlog: null }], { drain_last_advanced_at: null, embedding_model: null });
    const page = await openInTest(KnowledgeCoverageComponent);
    expect(page.text('[data-testid="indexer"]')).toContain('knowledgeCoverage.neverRan');
    expect(page.text('[data-testid="indexer"]')).toContain('knowledgeCoverage.noModel');
    expect(headings(page.page)).not.toContain('knowledgeCoverage.waiting');
  });

  it('offers to add a source only to those who may', async () => {
    setUp([], { drain_last_advanced_at: null, embedding_model: null });
    const page = await openInTest(KnowledgeCoverageComponent);
    expect(page.page.querySelectorAll('[data-new]')).toHaveLength(1);
  });

  // negative: somebody without the right to add sources is not offered it.
  it('does not offer it to the others', async () => {
    setUp([], { drain_last_advanced_at: null, embedding_model: null }, false);
    const page = await openInTest(KnowledgeCoverageComponent);
    expect(page.has('[data-new]')).toBe(false);
  });
});
