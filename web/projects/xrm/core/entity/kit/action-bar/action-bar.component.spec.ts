import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { ActionBarComponent } from './action-bar.component';
import { ActionItemsComponent, actionLabel, appliesTo, type CatalogAction, type Outcome } from './action-items.component';

const RECORD = '01900000-0000-7000-8000-0000000000b1';
const OTHER = '01900000-0000-7000-8000-0000000000b2';

function action(id: string, required: string[], extra: Partial<CatalogAction> = {}): CatalogAction {
  return { id, description: id, risk: 'Reversible', input_schema: { required }, ...extra };
}

const CATALOG: CatalogAction[] = [
  action('custom.book_survey', ['entity', 'record_id'], { risk: 'Consequential' }),
  action('custom.tag_all', ['entity', 'record_ids']),
  action('custom.lead_only', ['entity', 'record_id'], {
    input_schema: { required: ['entity', 'record_id'], properties: { entity: { enum: ['lead'] } } },
  }),
  action('custom.needs_more', ['entity', 'record_id', 'reason']),
  action('record.update', ['entity', 'record_id']),
];

describe('custom actions in a menu (AE1-T5)', () => {
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
  let confirm: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    api = { get: vi.fn(() => of({ items: CATALOG })), post: vi.fn(() => of({ status: 'completed', result: {} })) };
    confirm = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [ActionBarComponent, ActionItemsComponent],
      providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }],
    });
  });

  function onRecord() {
    const fixture = TestBed.createComponent(ActionItemsComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordId', RECORD);
    fixture.detectChanges();
    const said: (Outcome | null)[] = [];
    const ran = vi.fn();
    fixture.componentInstance.said.subscribe(outcome => said.push(outcome));
    fixture.componentInstance.ran.subscribe(ran);
    const items = () => {
      fixture.detectChanges();
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[data-action]')];
    };
    return { items, load: () => fixture.componentInstance.load(), run: (at: number) => fixture.componentInstance.run(CATALOG[at]), said, ran };
  }

  it('fits an action to a record or a selection of its own type', () => {
    expect(appliesTo(CATALOG[0], 'account', false)).toBe(true);
    expect(appliesTo(CATALOG[0], 'account', true)).toBe(false);
    expect(appliesTo(CATALOG[1], 'account', true)).toBe(true);
    expect(appliesTo(CATALOG[2], 'account', false)).toBe(false);
    expect(appliesTo(CATALOG[2], 'lead', false)).toBe(true);
    expect(appliesTo(CATALOG[3], 'account', false)).toBe(false);
    expect(appliesTo(CATALOG[4], 'account', false)).toBe(false);
    expect(actionLabel(CATALOG[0])).toBe('Book survey');
  });

  it('asks for the actions only when the menu opens, and once', () => {
    const { items, load } = onRecord();
    expect(api.get).not.toHaveBeenCalled();
    load();
    load();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(items().map(button => button.dataset['action'])).toEqual(['custom.book_survey']);
  });

  it('asks before an action with lasting effects, then runs it', async () => {
    api.post.mockReturnValueOnce(of({ status: 'confirmation_required', reason: 'It books a visit.' }));
    const { load, run, said, ran } = onRecord();
    load();
    await run(0);
    const url = `/api/v1/account/${RECORD}/actions/custom.book_survey`;
    expect(confirm.mock.calls[0][0]).toMatchObject({ title: 'Book survey', message: 'actionBar.confirm It books a visit.' });
    expect(api.post.mock.calls).toEqual([[url, { args: {}, confirm: false }], [url, { args: {}, confirm: true }]]);
    expect(said.at(-1)?.tone).toBe('good');
    expect(ran).toHaveBeenCalledWith('custom.book_survey');
  });

  it('does nothing more when the person says no', async () => {
    api.post.mockReturnValueOnce(of({ status: 'confirmation_required' }));
    confirm.mockResolvedValue(false);
    const { load, run, said, ran } = onRecord();
    load();
    await run(0);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(said).toEqual([null]);
    expect(ran).not.toHaveBeenCalled();
  });

  it('says why an action could not run', async () => {
    api.post.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden', message: 'x' })));
    const { load, run, said } = onRecord();
    load();
    await run(0);
    expect(said.at(-1)).toEqual({ tone: 'danger', text: 'words for the error' });
  });

  it('sends a selection as one list, and says that it went to approval', async () => {
    api.post.mockReturnValueOnce(of({ status: 'approval_required' }));
    const fixture = TestBed.createComponent(ActionBarComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordIds', [RECORD, OTHER]);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('[data-testid="action-bar-open"]')!.click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('[data-action="custom.tag_all"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledWith('/api/v1/actions/custom.tag_all/invoke', {
      args: { entity: 'account', record_ids: [RECORD, OTHER] }, confirm: false,
    });
    expect(el.querySelector('[data-testid="action-bar-notice"]')?.textContent).toContain('actionBar.approval');
  });

  it('says so when nothing applies', () => {
    api.get.mockReturnValue(of({ items: [] }));
    const fixture = TestBed.createComponent(ActionBarComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordIds', [RECORD]);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('[data-testid="action-bar-open"]')!.click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="action-bar-none"]')).not.toBeNull();
  });
});
