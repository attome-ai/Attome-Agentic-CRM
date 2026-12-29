import { TestBed } from '@angular/core/testing';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { BulkJobRunner, isBulkTerminal } from '@attome/xrm/core/entity/shared';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import {
  BULK_ACTIONS_SETTING, BulkEditDialogComponent, buildEditRequest, bulkEditableFields, bulkFailures, opsFor, savedActionsFor, withSavedAction,
} from './bulk-edit-dialog.component';

describe('bulk edit (PROD-12, B5-T4)', () => {
  it('offers every field but files, what is worked out, what a record is about, and the mark of deleted records', () => {
    const at = (field: FieldSchema, sort_order: number) => ({ ...field, sort_order });
    const offered = bulkEditableFields([
      at(testField('notes'), 3), at(testField('attachment', 'file'), 1), at(testField('is_active', 'bool'), 0), at(testChoice('status', ['open']), 2),
      at(testField('photo', 'image'), 4), at(testField('total', 'formula'), 5),
      at(testField('entity_name'), 6), at(testField('record_id', 'text', { options: { polymorphic: { pair: 'entity_name' } } as never }), 7),
    ]);
    expect(offered.map(field => field.name)).toEqual(['status', 'notes']);
  });

  it('offers each field only what the server accepts for it', () => {
    expect(opsFor(testField('n', 'number'))).toEqual(['set', 'clear', 'increment']);
    expect(opsFor(testField('t', 'text', { is_required: true }))).toEqual(['set']);
    expect(opsFor(testChoice('tags', ['a', 'b'], true))).toEqual(['set', 'clear', 'add', 'remove']);
  });

  // regression: a bulk edit once took the list's filters, which leave out its search and what the view adds.
  it('always names the records it changes', () => {
    const drafts = [{ attribute: 'amount', op: 'increment' as const, value: '5' }, { attribute: 'notes', op: 'clear' as const, value: 'ignored' }];
    const operations = [{ attribute: 'amount', op: 'increment', value: 5 }, { attribute: 'notes', op: 'clear' }];
    expect(buildEditRequest(['a', 'b'], drafts, false)).toEqual({ ids: ['a', 'b'], operations });
    expect(buildEditRequest(['a'], drafts, true)).toEqual({ ids: ['a'], operations, quiet: true });
  });

  it('names the record and the reason of everything that stayed as it was', () => {
    const status = {
      items: [
        { index: 0, ok: { attempts: 1, record_id: 'a' } },
        { index: 1, problem: { code: 'version_conflict', message: 'stale' } },
        { index: 2, problem: { code: 'item_failed', message: 'required' } },
      ],
    };
    expect(bulkFailures(status, ['a', 'b', 'c'])).toEqual([
      { index: 1, recordId: 'b', reason: 'conflict', message: 'stale' }, { index: 2, recordId: 'c', reason: 'failed', message: 'required' },
    ]);
    expect(bulkFailures({ errors: [{ index: 0, error: 'x' }] }, [])).toEqual([{ index: 0, recordId: null, reason: 'failed', message: 'x' }]);
    expect(bulkFailures(null, [])).toEqual([]);
  });

  it('keeps an edit under a name per record type, in place of one of the same name', () => {
    const first = withSavedAction({}, 'deal', { name: 'Close', operations: [{ attribute: 's', op: 'set', value: 'x' }] });
    const other = withSavedAction(first, 'lead', { name: 'Close', operations: [] });
    const again = withSavedAction(other, 'deal', { name: 'Close', operations: [{ attribute: 's', op: 'clear' }] });
    expect(savedActionsFor(again, 'deal')).toEqual([{ name: 'Close', operations: [{ attribute: 's', op: 'clear' }] }]);
    expect(savedActionsFor(again, 'lead')).toHaveLength(1);
    expect(savedActionsFor({ deal: [{ bad: true }] }, 'deal')).toEqual([]);
    expect(savedActionsFor('nonsense', 'deal')).toEqual([]);
  });
});

describe('BulkEditDialogComponent', () => {
  function create(settings: unknown = {}) {
    const fields = [testField('name', 'text', { is_required: true }), testField('city')];
    const put = vi.fn((..._args: unknown[]) => of({}));
    const entities = {
      getSchema: () => of({ id: 'e1', name: 'deal', plural_name: 'deals', fields, relationships: [] } as EntitySchema),
      bulkEditPreview: vi.fn((..._args: unknown[]) => of({ matched: 2, to_change: 1, unchanged: 1, samples: [{ id: 'a', before: { city: 'Riyadh' }, after: { city: null } }] }) as unknown),
      bulkEdit: vi.fn((..._args: unknown[]) => of({ id: 'op1', record_ids: ['a', 'b'], undo: [{ id: 'a' }] })),
      bulkEditUndo: vi.fn((..._args: unknown[]) => of({ id: 'op2', record_ids: ['a'], undo: [] })),
      bulkStatus: vi.fn((..._args: unknown[]) => of({ status: 'completed', total: 2, succeeded: 1, items: [{ index: 1, problem: { code: 'version_conflict', message: 'stale' } }] })),
    };
    TestBed.configureTestingModule({
      imports: [BulkEditDialogComponent],
      providers: [
        ...pageProviders({ put, get: () => of({ items: [{ key: BULK_ACTIONS_SETTING, value: settings }] }) }), { provide: EntityService, useValue: entities },
        { provide: BulkJobRunner, useValue: { poll: (read: () => ReturnType<typeof entities.bulkStatus>) => read() } },
      ],
    });
    const fixture = TestBed.createComponent(BulkEditDialogComponent);
    for (const [name, value] of Object.entries({ open: true, entityName: 'deal', recordIds: ['a', 'b'] })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, dialog: fixture.componentInstance, el, entities, put, text: () => { fixture.detectChanges(); return el.textContent ?? ''; } };
  }

  it('shows what will change before it changes anything, then what stayed as it was, and takes it back', async () => {
    const { dialog, el, entities, text } = create();
    const applied = vi.fn();
    dialog.applied.subscribe(applied);
    dialog.addOperation('city', 'clear');
    await dialog.runPreview();
    expect(entities.bulkEdit).not.toHaveBeenCalled();
    expect(text()).toContain('recordList.edit.someChange 1 1 2');
    expect(text()).toContain('Riyadh');
    await dialog.apply();
    expect(entities.bulkEdit).toHaveBeenCalledWith('deal', { ids: ['a', 'b'], operations: [{ attribute: 'city', op: 'clear' }] });
    expect(text()).toContain('recordList.edit.done 1 2');
    expect(el.querySelector('[data-testid="failures"]')?.textContent).toContain('recordList.edit.changedSince stale');
    await dialog.undo();
    expect(entities.bulkEditUndo).toHaveBeenCalledWith('deal', [{ id: 'a' }], false);
    expect(text()).toContain('recordList.edit.undone');
    expect(applied).toHaveBeenCalledTimes(2);
  });

  // negative: a field that must have a value is not emptied by leaving its box blank.
  it('asks for a value that is missing', async () => {
    const { dialog, entities } = create();
    dialog.addOperation('name');
    await dialog.runPreview();
    expect(entities.bulkEditPreview).not.toHaveBeenCalled();
  });

  it('says why it was refused, and stays where it was', async () => {
    const { dialog, entities } = create();
    dialog.addOperation('city', 'clear');
    entities.bulkEditPreview.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden' })));
    await dialog.runPreview();
    expect(dialog.error()).toBe('words for the error');
    expect(dialog.step()).toBe('edit');
  });

  it('keeps an edit for the next time, and runs a kept one', async () => {
    const kept = { name: 'Clear city', operations: [{ attribute: 'city', op: 'clear' as const }] };
    const { dialog, put, entities } = create({ deal: [kept] });
    expect(dialog.saved()).toEqual([kept]);
    dialog.useSaved(kept);
    await vi.waitFor(() => expect(dialog.step()).toBe('preview'));
    expect(entities.bulkEditPreview).toHaveBeenCalledWith('deal', { ids: ['a', 'b'], operations: kept.operations });
    dialog.saveName.set(' Again ');
    await dialog.saveAction();
    expect(put).toHaveBeenCalledWith(`/api/v1/settings/me/${BULK_ACTIONS_SETTING}`, { value: { deal: [{ ...kept, name: 'Again' }, kept] } });
  });

  it('waits only for what is still running', () => {
    expect(['completed', 'failed', 'running', 'queued'].map(isBulkTerminal)).toEqual([true, true, false, false]);
  });
});
