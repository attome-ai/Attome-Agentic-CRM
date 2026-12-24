import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import { PromptEditorComponent } from './prompt-editor.component';

const KIND = '/api/v1/admin/model/prompt_override';
const own = { id: 'o1', kind: 'prompt_override', name: 'own', version_no: 1, kind_schema_version: 1, state: 'published', content_hash: 'h1', created_at: '',
  doc: { prompt: 'record.summarize', sections: [{ name: 'Text 1', text: 'Be brief.' }], rollout: { share: 20 } } };

function open(over: Record<string, () => Observable<unknown>> = {}, leave = true) {
  const get = vi.fn((path: string): Observable<unknown> => path === `${KIND}/o1` ? of(own) : of({ items: [
    { action_id: 'text.translate', version: 'text.translate/v1', text: 'Translate it.' },
    { action_id: 'record.summarize', version: 'record.summarize/v2', text: 'Summarise it.' },
  ] }));
  const post = vi.fn((path: string, _body: unknown): Observable<unknown> => over[path.split('/').at(-1)!]?.() ?? of(path.endsWith('/preview/summary')
    ? { messages: [{ role: 'system', content: 'Summarise it.\nBe brief.' }] } : { id: 'o1', version_no: 2, content_hash: 'h2', issues: [] }));
  const confirm = vi.fn(async () => leave);
  TestBed.configureTestingModule({
    imports: [PromptEditorComponent],
    providers: [...pageProviders({ get, post, getAllPages: (path: string) => of(path === KIND ? [{ id: 'o1' }] : []) }), { provide: DialogService, useValue: { confirm } }],
  });
  const fixture = TestBed.createComponent(PromptEditorComponent);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const mark = (name: string) => host.querySelector<HTMLElement>(`[data-testid="${name}"]`);
  return {
    fixture, host, page: fixture.componentInstance, post, confirm, mark,
    show: (prompt: string) => { host.querySelector<HTMLElement>(`[data-prompt="${prompt}"]`)!.click(); fixture.detectChanges(); },
    write: (at: number, text: string) => {
      const field = host.querySelector<HTMLTextAreaElement>(`[data-section="${at}"]`)!;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    },
    save: () => { host.querySelector('#prompt-form')!.dispatchEvent(new Event('submit', { cancelable: true })); fixture.detectChanges(); },
  };
}

describe('PromptEditorComponent', () => {
  it('names the jobs in words, and says which have texts of their own', () => {
    const { mark } = open();

    const rows = [...mark('prompts')!.querySelectorAll('tbody tr')].map(row => row.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows[0]).toContain('Record summarize');
    expect(rows[0]).toContain('promptEditor.own promptEditor.forSome 20');
    expect(rows[1]).toContain('promptEditor.shipped');
  });

  it('puts a new text in use when it is saved', () => {
    const { host, page, post, show, write, save, mark } = open();
    show('text.translate');
    expect(host.querySelector('details pre')?.textContent).toBe('Translate it.');
    expect((mark('prompt-save') as HTMLButtonElement).disabled).toBe(true);
    mark('prompt-add')!.click();
    TestBed.tick();
    write(0, 'Use formal words.');
    save();

    const [kept, used] = post.mock.calls;
    expect(kept[1]).toEqual({ base_hash: '', name: 'override text.translate', commands: [
      { op: 'set', path: '/prompt', value: 'text.translate' }, { op: 'set', path: '/sections', value: [{ name: 'promptEditor.text 1', text: 'Use formal words.' }] },
    ] });
    expect(used[0]).toBe(kept[0].replace('/commands', '/publish'));
    expect(page.open()).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('promptEditor.saved');
  });

  it('keeps texts that could not be used yet, and starts from them again', () => {
    const { page, post, show, write, save } = open({ publish: () => throwError(() => ({ status: 503 })) });
    show('record.summarize');
    write(0, 'Be very brief.');
    save();
    expect(page.problem()).toBe('words for the error');
    expect(page.waiting()).toBe(true);
    expect(page.changed()).toBe(false);

    save();
    expect(post.mock.calls.at(-2)![1]).toEqual(expect.objectContaining({ base_hash: 'h2', name: null }));
  });

  it('asks before it drops what nobody saved', async () => {
    const { page, show, write, confirm } = open({}, false);
    show('record.summarize');
    await page.close();
    expect(page.open()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();

    show('record.summarize');
    write(0, 'Something else');
    await page.close();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(page.open()).not.toBeNull();
  });

  it('shows what the model gets for a record, where the server can', () => {
    const { fixture, host, page, post, show, mark } = open();
    show('text.translate');
    expect(mark('prompt-try')).toBeNull();

    show('record.summarize');
    page.record.set({ entity: 'deal', id: 'd1', name: 'Pump' } as never);
    fixture.detectChanges();
    mark('prompt-try')!.click();
    fixture.detectChanges();
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/ai/preview/summary', { entity: 'deal', record_id: 'd1' });
    expect(host.querySelector('[data-role="system"] pre')?.textContent).toContain('Be brief.');
  });
});
