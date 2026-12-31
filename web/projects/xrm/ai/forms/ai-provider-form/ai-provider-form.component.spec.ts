import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { NEVER, type Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { testField } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { AiProviderFormComponent } from './ai-provider-form.component';

const KEY = '/api/v1/admin/ai/providers/r1/credential';
const FETCH = '/api/v1/admin/ai/providers/r1/models/fetch';
const refused = (message: string) => throwError(() => apiErrorOf(422, { error: 'validation_error', message }, null));

async function open(answers: Record<string, (body?: unknown) => Observable<unknown>> = {}, data: Record<string, unknown> | null = { name: 'Local' }) {
  const record = recordProviders({ entity: 'ai_provider', name: 'Provider', fields: [testField('name'), testField('endpoint_url')], data: data ?? {} }, {
    [`post ${KEY}`]: () => of({ is_set: true, updated_at: '2026-12-24T10:00:00Z' }),
    [`post ${FETCH}`]: () => of({ models: [{ id: 'qwen3', display_name: 'Qwen 3' }, { id: 'bge-embed', display_name: null }, { id: 'old', display_name: 'Old' }] }),
    'post /api/v1/query/execute': () => of({ data: { records: [{ id: 'm1', provider_model_id: 'old' }] } }),
    'post /api/v1/ai_model': () => of({ id: 'm2', data: {}, row_version: 1 }), ...answers,
  });
  TestBed.configureTestingModule({ providers: record.providers });
  const page = await openInTest(AiProviderFormComponent, { name: 'ai_provider', id: data ? 'r1' : null });
  const posted = (path: string) => record.sent.filter(([one]) => one === path).map(([, body]) => body);
  return { ...page, ...record, posted };
}

describe('The key of a model provider', () => {
  it('is saved with the ordinary Save, and not kept in the page', async () => {
    const page = await open();
    expect(page.text('[data-key-state]')).toBe('aiProviderForm.keyMissing');
    await page.type('[data-key]', ' sk-123 ');
    await page.submit('form');
    expect(page.posted(KEY)).toEqual([{ api_key: 'sk-123' }]);
    // Nothing else was changed: the record itself is left alone.
    expect(page.patch).not.toHaveBeenCalled();
    expect(page.find<HTMLInputElement>('[data-key]').value).toBe('');
    expect(page.text('[data-key-state]')).toBe('aiProviderForm.keyThere');
  });

  it('stays in its field when it could not be stored', async () => {
    const page = await open({ [`post ${KEY}`]: () => refused('No encryption key') });
    await page.type('[data-key]', 'sk-123');
    await page.submit('form');
    expect(page.has('[data-key-error]')).toBe(true);
    expect(page.find<HTMLInputElement>('[data-key]').value).toBe('sk-123');
  });

  // regression: a second Save while the key was on its way after its record never came to an end.
  it('is stored once, and the page can be saved again after it', async () => {
    const stored = new Subject<unknown>();
    const page = await open({ [`post ${KEY}`]: () => stored });
    const form = page.fixture.componentInstance;
    form.edit();
    form.form().get('name')!.markAsDirty();
    form.form().get('name')!.setValue('Mine');
    await page.type('[data-key]', 'sk-123');
    await page.submit('form');
    await page.submit('form');
    expect([page.posted(KEY).length, form.saving()]).toEqual([1, false]);
    stored.next({ is_set: true, updated_at: '2026-12-31T10:00:00Z' });
    await page.settle();
    expect([form.canSave(), page.find<HTMLInputElement>('[data-key]').value]).toEqual([false, '']);
  });

  it('is never shown, only that there is one', async () => {
    const page = await open({}, { name: 'Local', credential_ref: 'vault:9' });
    expect(page.text('[data-key-state]')).toBe('aiProviderForm.keyThere');
    expect(page.page.textContent).not.toContain('vault:9');
  });
});

describe('The models of a provider', () => {
  it('are added once each, and wait for approval', async () => {
    const page = await open();
    await page.press('[data-ask]');
    expect(page.rows('provider-models')).toHaveLength(3);
    // This one is there already.
    expect(page.find<HTMLInputElement>('[data-pick="old"]').disabled).toBe(true);
    await page.press('[data-pick="qwen3"]');
    await page.press('[data-pick="bge-embed"]');
    await page.press('[data-add]');
    expect(page.posted('/api/v1/ai_model')).toEqual([
      { name: 'Qwen 3', provider_ref: 'r1', provider_model_id: 'qwen3', approval_status: 'pending', model_type: 'chat' },
      { name: 'bge-embed', provider_ref: 'r1', provider_model_id: 'bge-embed', approval_status: 'pending', model_type: 'embedding' },
    ]);
    expect(page.text('[data-added]')).toContain('2');
    expect(page.find<HTMLInputElement>('[data-pick="qwen3"]').disabled).toBe(true);
    expect(page.has('[data-add]')).toBe(false);
  });

  it('cannot be added before it is known which are there', async () => {
    const page = await open({ 'post /api/v1/query/execute': () => NEVER });
    await page.press('[data-ask]');
    await page.press('[data-pick="qwen3"]');
    expect(page.find<HTMLButtonElement>('[data-add]').disabled).toBe(true);
  });

  it('says which failed and keeps it ticked, while the others are added', async () => {
    const page = await open({ 'post /api/v1/ai_model': body => ((body as { provider_model_id: string }).provider_model_id === 'qwen3' ? refused('No') : of({ id: 'm2', data: {}, row_version: 1 })) });
    await page.press('[data-ask]');
    await page.press('[data-pick="qwen3"]');
    await page.press('[data-pick="bge-embed"]');
    await page.press('[data-add]');
    expect(page.text('[data-added]')).toContain('1');
    expect(page.text('[data-add-error]')).toContain('words for the error');
    expect(page.find<HTMLInputElement>('[data-pick="qwen3"]').checked).toBe(true);
    expect(page.find<HTMLInputElement>('[data-pick="qwen3"]').disabled).toBe(false);
  });

  it('says why the provider did not answer', async () => {
    const page = await open({ [`post ${FETCH}`]: () => refused('No route') });
    await page.press('[data-ask]');
    expect(page.has('[data-models-error]')).toBe(true);
    expect(page.has('[data-testid="provider-models"]')).toBe(false);
  });

  it('are asked for once the provider is saved', async () => {
    expect((await open({}, null)).has('[data-ask]')).toBe(false);
  });
});
