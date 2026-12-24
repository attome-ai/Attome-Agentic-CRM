import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { UploadPipeline } from '../fields/field/upload-pipeline';
import { FileUploadService } from '../shared/field/file-upload.service';
import { ShareTargetComponent } from './share-target.component';

/** A Cache Storage holding one share, as `public/sw.js` keeps it. */
function kept(meta: object | null, ...bodies: string[]) {
  const entries = new Map<string, Response>(meta ? [['/share-target/meta', new Response(JSON.stringify(meta))]] : []);
  bodies.forEach((body, at) => entries.set(`/share-target/file/${at}`, new Response(body)));
  return { open: vi.fn(async () => ({ match: vi.fn(async (key: string) => entries.get(key)?.clone()) })), delete: vi.fn(async () => true) };
}
const FILES = [{ name: 'a.pdf', type: 'application/pdf' }, { name: 'b.png', type: 'image/png' }];
const TWO_FILES = { title: '', text: 'From my phone', url: 'https://example.test/x', files: FILES };

describe('ShareTargetComponent (B19-T2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(store: ReturnType<typeof kept>) {
    vi.stubGlobal('caches', store);
    let made = 0;
    const entities = { create: vi.fn(() => of({ id: `doc-${++made}` })), update: vi.fn(() => of({})) };
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({}, 'u-1'),
        { provide: EntityService, useValue: entities },
        { provide: FileUploadService, useValue: {} },
      ],
    });
    const page = await openInTest(ShareTargetComponent);
    await page.settle();
    return { page, entities };
  }

  it('saves each file as one of my documents, then forgets the share', async () => {
    const run = vi.spyOn(UploadPipeline.prototype, 'run').mockResolvedValue({ kind: 'clean', finalKey: 'k' });
    const store = kept(TWO_FILES, 'pdf', 'png');
    const { page, entities } = await open(store);
    expect(page.text('[data-share-file="a.pdf"]')).toContain('shareTarget.state.waiting');
    await page.press('[data-share-save]');
    expect(entities.create).toHaveBeenCalledWith('attome_document', { name: 'a.pdf', entity_name: 'user_account', record_id: 'u-1', folder: 'shared' });
    expect(run).toHaveBeenCalledTimes(2);
    expect(entities.update).toHaveBeenCalledWith('attome_document', 'doc-1', { file: 'k' }, 0);
    expect(store.delete).toHaveBeenCalledWith('attome-share');
    expect(page.has('[data-share-done]')).toBe(true);
  });

  // regression: a second try saved the files that were saved already once more.
  it('says why a file was refused, and tries only that one again', async () => {
    const run = vi.spyOn(UploadPipeline.prototype, 'run').mockResolvedValue({ kind: 'clean', finalKey: 'k' }).mockResolvedValueOnce({ kind: 'rejected', message: 'It holds a virus.' });
    const store = kept(TWO_FILES, 'pdf', 'png');
    const { page, entities } = await open(store);
    await page.press('[data-share-save]');
    expect(page.text('[data-share-file="a.pdf"]')).toContain('It holds a virus.');
    expect(store.delete).not.toHaveBeenCalled();
    await page.press('[data-share-save]');
    expect(run).toHaveBeenCalledTimes(3);
    expect(entities.create).toHaveBeenCalledTimes(2);
    expect(page.has('[data-share-done]')).toBe(true);
  });

  // regression: a shared link without a file was answered with "Nothing was shared".
  it('shows a shared text and its link to copy', async () => {
    const { page } = await open(kept({ title: 'A page', text: 'Read this', url: 'https://example.test/x', files: [] }));
    expect(page.text('[data-share-text]')).toContain('A page Read this https://example.test/x');
    expect(page.has('[data-share-save]')).toBe(false);
    await page.press('[data-share-dismiss]');
    expect(page.has('[data-share-empty]')).toBe(true);
  });

  it('says so when nothing was kept', async () => {
    const { page } = await open(kept(null));
    expect(page.has('[data-share-empty]')).toBe(true);
  });
});
