import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { FormControl } from '@angular/forms';
import { Router } from '@angular/router';
import { Subject, defer, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityRecord, EntitySchema } from '@attome/xrm';
import { Announcer, CommandRegistry, CurrencyService, LangService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { EntityService, RecordChangeNotifier, entityListRoute, recordTabDefs } from '@attome/xrm/core/entity/data';
import { pageProviders } from '../../../testing/page-providers';
import { SAVED_CONFIRMATION_MS, EngineFormBase } from './xrm-form.base';

const SCHEMA: EntitySchema = {
  id: 'e1',
  name: 'User',
  logical_name: 'user_account',
  fields: [
    {
      id: 'f1', entity_id: 'e1', name: 'user_name', display_name: 'Username',
      field_type: 'text', options: null, sort_order: 0, is_required: false,
    },
    {
      id: 'f2', entity_id: 'e1', name: 'is_active', display_name: 'Is Active',
      field_type: 'bool', options: null, sort_order: 1, is_required: false,
    },
  ],
} as unknown as EntitySchema;

function record(userName: string, rowVersion: number): EntityRecord {
  return {
    id: 'rec-1',
    entity_id: 'e1',
    row_version: rowVersion,
    data: { user_name: userName, is_active: true },
  } as unknown as EntityRecord;
}

@Component({ standalone: true, template: '' })
class TestFormComponent extends EngineFormBase {}

/** The page of a deal: some of its tabs belong to features. */
@Component({ standalone: true, template: '' })
class TestDealFormComponent extends EngineFormBase {
  protected override defineTabs() { return recordTabDefs(this.name(), key => key, ['notes', 'lines', 'team', 'splits']); }
}

/** B22-T3: what the form read out, per test. */
const announcer = { announce: vi.fn(), clear: vi.fn() };
const language = signal('en');
const words = {
  translate: (key: string) => key, current: language, intlLocale: () => 'en-GB', isRtl: () => false, errorText: (error: { message: string }) => error.message,
};
beforeEach(() => { announcer.announce.mockClear(); language.set('en'); });

describe('EngineFormBase — submit button state', () => {
  const navigate = vi.fn();
  let svc: {
    getSchema: ReturnType<typeof vi.fn>;
    get:       ReturnType<typeof vi.fn>;
    update:    ReturnType<typeof vi.fn>;
    create:    ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    navigate.mockReset();
    svc = {
      getSchema: vi.fn().mockReturnValue(of(SCHEMA)),
      get:       vi.fn().mockReturnValue(of(record('before', 3))),
      update:    vi.fn().mockReturnValue(of(record('after', 4))),
      create:    vi.fn().mockReturnValue(of(record('created', 0))),
    };
    TestBed.configureTestingModule({
      imports: [TestFormComponent],
      providers: [
        ...pageProviders({}),
        { provide: EntityService, useValue: svc },
        {
          provide: Router,
          useValue: {
            navigate,
            url: '/',
            // buildFormGroup() reads this to seed related-grid "create with
            // locked parent" query-param defaults — no query params in these tests.
            parseUrl: () => ({ queryParamMap: { get: () => null } }),
          },
        },
        { provide: LangService, useValue: words },
        { provide: Announcer, useValue: announcer },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function editForm() {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.componentRef.setInput('id', 'rec-1');
    fixture.detectChanges();
    fixture.componentInstance.edit();
    fixture.detectChanges();
    return fixture;
  }

  it('fetches the labels again when the language changes, and keeps what was typed', () => {
    const fixture = editForm();
    const c = fixture.componentInstance;
    const field = SCHEMA.fields[0].name;
    c.form().get(field)!.setValue('typed');
    svc.getSchema.mockReturnValue(of({ ...SCHEMA, fields: SCHEMA.fields.map(f => ({ ...f, display_name: 'اسم' })) }));

    language.set('ar');
    fixture.detectChanges();

    expect(c.label(field)).toBe('اسم');
    expect(c.form().get(field)!.value).toBe('typed');
  });

  it('names the currency of a record only where no amount says it, or while it is changed', () => {
    const [text] = SCHEMA.fields;
    svc.getSchema.mockReturnValue(of({ ...SCHEMA, fields: [
      ...SCHEMA.fields, { ...text, id: 'f-c', name: 'currency' }, { ...text, id: 'f-a', name: 'amount', field_type: 'currency' },
    ] }));
    const read = (data: object) => {
      svc.get.mockReturnValue(of({ ...record('x', 1), data: { currency: 'SAR', ...data } }));
      const fixture = TestBed.createComponent(TestFormComponent);
      fixture.componentRef.setInput('name', 'user_account');
      fixture.componentRef.setInput('id', 'rec-1');
      fixture.detectChanges();
      return fixture.componentInstance;
    };
    const invoice = read({ amount: 120 });
    expect(invoice.isHidden('currency')).toBe(true);
    expect([read({ amount: null }), read({ amount: 120, amount_currency: 'USD' })].map(page => page.isHidden('currency'))).toEqual([false, false]);
    invoice.edit();
    expect(invoice.isHidden('currency')).toBe(false);
  });

  it('has the tabs of a feature only while that is switched on', () => {
    const flags = { ensureLoaded: vi.fn(), on: signal(['sales.deal_teams']), isOn: (key: string) => flags.on().includes(key) };
    TestBed.overrideProvider(FeatureFlagsService, { useValue: flags });
    const tabsOf = (entity: string) => {
      const fixture = TestBed.createComponent(TestDealFormComponent);
      fixture.componentRef.setInput('name', entity);
      fixture.detectChanges();
      return () => fixture.componentInstance.tabs().map(tab => tab.id);
    };
    expect(tabsOf('contact')()).toEqual(['notes']);
    // Nobody asks for the features where no tab needs one.
    expect(flags.ensureLoaded).not.toHaveBeenCalled();
    const deal = tabsOf('opportunity');
    expect(flags.ensureLoaded).toHaveBeenCalled();
    expect(deal()).toEqual(['notes', 'team']);
    flags.on.set(['sales.opportunity_lines', 'sales.splits']);
    expect(deal()).toEqual(['lines', 'notes', 'splits']);
  });

  // regression: a field of several choices starts as an empty list, which was taken for a choice somebody had made.
  it('starts a new record with the choices its type sets, also where there can be several', () => {
    const several = { ...SCHEMA.fields[0], id: 'f-channels', name: 'channels', field_type: 'choice', options: { choices: ['web', 'shop'], multi: true } };
    svc.getSchema.mockReturnValue(of({ ...SCHEMA, fields: [...SCHEMA.fields, several] }));
    Object.assign(svc, { newDefaults: vi.fn().mockReturnValue(of({ channels: ['web'] })) });
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.detectChanges();
    expect(fixture.componentInstance.form().get('channels')!.value).toEqual(['web']);
  });

  describe('a new record about money', () => {
    const CURRENCY = { ...SCHEMA.fields[0], id: 'f-currency', name: 'currency', display_name: 'Currency', field_type: 'text' };

    function newForm(defaults: Record<string, unknown> = {}) {
      const company = { known: signal(false), baseCurrency: signal('USD') };
      TestBed.overrideProvider(CurrencyService, { useValue: company });
      svc.getSchema.mockReturnValue(of({ ...SCHEMA, fields: [...SCHEMA.fields, CURRENCY] }));
      Object.assign(svc, { newDefaults: vi.fn().mockReturnValue(of(defaults)) });
      const fixture = TestBed.createComponent(TestFormComponent);
      fixture.componentRef.setInput('name', 'user_account');
      fixture.detectChanges();
      const answer = () => {
        company.baseCurrency.set('SAR');
        company.known.set(true);
        fixture.detectChanges();
      };
      return { page: fixture.componentInstance, control: fixture.componentInstance.form().get('currency')!, answer };
    }

    it('starts in the company\'s own currency, once that is known', () => {
      const { page, control, answer } = newForm();
      // Not in the built-in list's guess.
      expect(control.value).toBeFalsy();
      answer();
      expect(control.value).toBe('SAR');
      expect(page.dirty()).toBe(false);
    });

    it('starts in the one its type sets', () => {
      const set = newForm({ currency: 'EUR' });
      set.answer();
      expect(set.control.value).toBe('EUR');
    });

    it('does not take back what somebody chose before the answer came', () => {
      const { control, answer } = newForm();
      control.markAsDirty();
      control.setValue('');
      answer();
      expect(control.value).toBe('');
    });
  });

  it('disables update on a freshly loaded record and enables it once edited', () => {
    const c = editForm().componentInstance;

    expect(c.dirty()).toBe(false);
    expect(c.canSave()).toBe(false);

    // markAsDirty is what a real control does on user input; patchValue alone
    // (the load path) deliberately does not.
    c.form().get('user_name')!.markAsDirty();
    c.form().get('user_name')!.setValue('typed');

    expect(c.dirty()).toBe(true);
    expect(c.canSave()).toBe(true);
  });

  it('opens a record to be read, and lets it be changed after Edit', () => {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.componentRef.setInput('id', 'rec-1');
    fixture.detectChanges();
    const c = fixture.componentInstance;
    expect(c.reading()).toBe(true);
    expect(c.form().get('user_name')!.disabled).toBe(true);

    c.edit();
    fixture.detectChanges();
    expect(c.reading()).toBe(false);
    expect(c.form().get('user_name')!.enabled).toBe(true);
  });

  it('says why the record type or the record could not be read, and tries again', () => {
    svc.get.mockReturnValueOnce(throwError(() => ({ kind: 'internal', status: 500, message: 'x' })));
    const c = editForm().componentInstance;
    expect(c.loadFailure()?.status).toBe(500);
    c.retry();
    expect(c.loadFailure()).toBeNull();
    expect(c.savedValues()['user_name']).toBe('before');
  });

  it('ignores a submit while the form is pristine', () => {
    const c = editForm().componentInstance;

    c.save();

    expect(svc.update).not.toHaveBeenCalled();
  });

  it('stays on the record after an update, confirms, and re-arms on the next edit', () => {
    const c = editForm().componentInstance;
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');

    c.save();

    expect(svc.update).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    expect(c.justSaved()).toBe(true);
    expect(c.dirty()).toBe(false);
    expect(c.canSave()).toBe(false);
    // B22-T3: a screen reader hears the save.
    expect(announcer.announce).toHaveBeenCalledWith('xrmForm.saved');
    // Patched from the response, so the next If-Match carries row_version 4.
    expect(control.value).toBe('after');

    control.markAsDirty();
    control.setValue('typed again');

    expect(c.justSaved()).toBe(false);
    expect(c.canSave()).toBe(true);
  });

  // regression: what somebody typed between pressing Save and the answer was replaced by what was stored, without a word.
  it('keeps what is typed while a save is on its way, as a change of what is stored now', () => {
    const c = editForm().componentInstance;
    const answer = new Subject<EntityRecord>();
    svc.update.mockReturnValueOnce(answer);
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('one');
    c.save();
    control.setValue('one and more');
    answer.next(record('one', 4));
    expect([control.value, c.savedValues()['user_name']]).toEqual(['one and more', 'one']);
    expect([c.dirty(), c.canSave(), c.reading(), c.justSaved()]).toEqual([true, true, false, false]);
    c.save();
    expect(svc.update.mock.calls[1].slice(2, 4)).toEqual([{ user_name: 'one and more' }, 4]);
    expect([c.dirty(), c.reading()]).toEqual([false, true]);
  });

  it('drops the tick back to the idle button a few seconds after the save', () => {
    const c = editForm().componentInstance;
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');

    c.save();
    expect(c.justSaved()).toBe(true);

    vi.advanceTimersByTime(SAVED_CONFIRMATION_MS - 1);
    expect(c.justSaved()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(c.justSaved()).toBe(false);
    // Back to "Update", still disabled — a pristine record has nothing to save.
    expect(c.canSave()).toBe(false);
  });

  it('does not leave a pending tick timer behind when the form is destroyed', () => {
    const fixture = editForm();
    const c = fixture.componentInstance;
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');
    c.save();

    fixture.destroy();
    // What Angular itself planned for the next moment.
    vi.advanceTimersByTime(50);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not patch a destroyed form when the record request resolves after destroy', () => {
    // A Subject, not `of(...)`, so the GET is still in flight when we destroy
    // — the regression this covers is a navigate-away-mid-load race: without
    // `takeUntilDestroyed`, loadRecord()'s subscription outlives the
    // component and patches a form that no longer exists.
    const pending = new Subject<EntityRecord>();
    svc.get.mockReturnValue(pending.asObservable());

    const fixture = editForm();
    const c = fixture.componentInstance;
    const patchSpy = vi.spyOn(c.form(), 'patchValue');

    fixture.destroy();
    pending.next(record('arrived-after-destroy', 9));

    expect(patchSpy).not.toHaveBeenCalled();
  });

  it('sends the row_version the server returned on a second consecutive save', () => {
    const c = editForm().componentInstance;
    const control = c.form().get('user_name')!;

    control.markAsDirty();
    control.setValue('one');
    c.save();
    control.markAsDirty();
    control.setValue('two');
    c.save();

    expect(svc.update).toHaveBeenCalledTimes(2);
    expect(svc.update.mock.calls[0][3]).toBe(3);
    expect(svc.update.mock.calls[1][3]).toBe(4);
  });

  // ── A16-T3: conflicts ────────────────────────────────────────────────────

  it('sends only the changed attributes, asking the server to merge', () => {
    const c = editForm().componentInstance;
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');

    c.save();

    expect(svc.update).toHaveBeenCalledWith('user_account', 'rec-1', { user_name: 'typed' }, 3, { mergeAttributes: true });
  });

  it('sends the type of a record together with its id, also when only the record changed', () => {
    const text = (name: string, options: object | null = null) => ({ ...SCHEMA.fields[0], name, options }) as EntitySchema['fields'][number];
    svc.getSchema.mockReturnValue(of({ ...SCHEMA, fields: [text('subject'), text('entity_name'), text('record_id', { polymorphic: { pair: 'entity_name', any: true } })] }));
    svc.get.mockReturnValue(of({ ...record('', 3), data: { subject: 'Visit', entity_name: 'account', record_id: 'a-1' } }));
    const c = editForm().componentInstance;
    c.form().patchValue({ entity_name: 'account', record_id: 'a-2' });
    c.form().markAsDirty();

    // regression: a control that says "changed" after it set its value left the form as if nothing was typed.
    expect(c.unsaved()).toBe(true);
    c.save();

    expect(svc.update.mock.lastCall?.[2]).toEqual({ entity_name: 'account', record_id: 'a-2' });
  });

  function conflictOn(version: number) {
    return {
      kind: 'version_conflict', status: 409, message: '',
      versionConflict: {
        currentVersion: version, lastChangedBy: 'Sara', lastChangedAt: null,
        changedAttributes: [{ name: 'user_name', their_value: 'theirs', changed_by: 'Sara', changed_at: null }],
        hiddenChanges: 0,
      },
    };
  }

  it('keeps the typed values on a 409 and lists what changed', () => {
    const c = editForm().componentInstance;
    svc.update.mockReturnValueOnce(throwError(() => conflictOn(5)));
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');

    c.save();

    expect(c.conflict()).toBe(true);
    expect(c.conflictDetails()?.currentVersion).toBe(5);
    expect(c.conflictDetails()?.changedAttributes.map(a => a.name)).toEqual(['user_name']);
    expect(control.value).toBe('typed');

    c.dismissConflict();
    expect(c.conflictDetails()).toBeNull();
    expect(control.value).toBe('typed');
  });

  it('saves again at the newer version with "keep mine"', () => {
    const c = editForm().componentInstance;
    svc.update.mockReturnValueOnce(throwError(() => conflictOn(5)));
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');
    c.save();

    c.resolveConflict({ user_name: 'mine' });

    expect(svc.update).toHaveBeenCalledTimes(2);
    expect(svc.update.mock.calls[1][2]).toEqual({ user_name: 'typed' });
    expect(svc.update.mock.calls[1][3]).toBe(5);
    expect(c.conflictDetails()).toBeNull();
  });

  it('leaves an attribute to the other writer with "take theirs" and then shows their value', () => {
    const c = editForm().componentInstance;
    svc.update.mockReturnValueOnce(throwError(() => conflictOn(5)));
    svc.update.mockReturnValueOnce(of(record('theirs', 6)));
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');
    c.save();

    c.resolveConflict({ user_name: 'theirs' });

    const sent = svc.update.mock.calls[1][2] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('user_name');
    expect(control.value).toBe('theirs');
  });

  it('names the attributes a save was merged over', () => {
    const c = editForm().componentInstance;
    svc.update.mockReturnValueOnce(of({ ...record('after', 4), merged_over: ['is_active'] }));
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');

    c.save();

    expect(c.mergedOver()).toEqual(['is_active']);
    control.markAsDirty();
    control.setValue('again');
    c.save();
    expect(c.mergedOver()).toEqual([]);
  });

  it('re-reads the record when a widget changes it on the server (U18), so the next save carries the new row_version', () => {
    const c = editForm().componentInstance;
    c.form().get('is_active')!.markAsDirty();
    c.form().get('is_active')!.setValue(false);
    svc.get.mockReturnValue(of(record('restored', 7)));

    TestBed.inject(RecordChangeNotifier).notify({
      entityName: 'user_account', recordId: 'rec-1', fields: ['user_name'],
    });

    expect(c.form().get('user_name')!.value).toBe('restored');
    // The operator's other unsaved edit survives, and the form stays dirty for it.
    expect(c.form().get('is_active')!.value).toBe(false);
    expect(c.dirty()).toBe(true);
    c.save();
    expect(svc.update.mock.calls.at(-1)![3]).toBe(7);
  });

  it('ignores record changes for another record or entity', () => {
    editForm();
    const calls = svc.get.mock.calls.length;
    const notifier = TestBed.inject(RecordChangeNotifier);
    notifier.notify({ entityName: 'user_account', recordId: 'other', fields: ['user_name'] });
    notifier.notify({ entityName: 'contact', recordId: 'rec-1', fields: ['user_name'] });
    expect(svc.get.mock.calls.length).toBe(calls);
  });

  it('switches to the new record\'s own form after a create, and does not gate it on dirty', () => {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.detectChanges();
    const c = fixture.componentInstance;

    expect(c.canSave()).toBe(true);
    // Said while the page still stands at the empty form's address.
    const told = vi.fn(() => expect(navigate).not.toHaveBeenCalled());
    TestBed.inject(RecordChangeNotifier).created.subscribe(told);

    c.save();

    expect(told).toHaveBeenCalledExactlyOnceWith({ entityName: 'user_account', recordId: 'rec-1' });
    expect(svc.create).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(
      ['/xrm', 'entity', 'user_account', 'form'],
      { queryParams: { id: 'rec-1' } },
    );
  });

  // regression: a second press on Save, in the moment before the page had the address of the new record, made another one.
  it('does not make a new record twice, also before it has its address', () => {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.save();
    c.save();
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');
    c.save();
    expect(svc.create).toHaveBeenCalledOnce();
    expect(svc.update.mock.calls.map(call => call.slice(1, 4))).toEqual([['rec-1', { user_name: 'typed' }, 0]]);
  });

  // regression: an action that waited for the save was told that nothing was stored when somebody pressed Enter meanwhile.
  it('has an action that waits for a save wait on, and stores first what was typed since', async () => {
    const c = editForm().componentInstance;
    const [first, second] = [new Subject<EntityRecord>(), new Subject<EntityRecord>()];
    svc.update.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('one');
    c.save();
    control.setValue('one and more');
    const done = vi.fn();
    void c.saveFirst().then(done);
    c.save();
    first.next(record('one', 4));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    expect(svc.update.mock.calls[1].slice(2, 4)).toEqual([{ user_name: 'one and more' }, 4]);
    second.next(record('one and more', 5));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledExactlyOnceWith('rec-1');
  });

  // regression: "10x" stayed in an amount's box, and kept the record from being saved, after "Cancel" and "Edit".
  it('puts every box back with Cancel, also one whose text never became a value', async () => {
    TestBed.overrideProvider(DialogService, { useValue: { confirm: () => Promise.resolve(true) } });
    const c = editForm().componentInstance;
    const control = c.form().get('user_name') as FormControl;
    const box = vi.fn();
    control.registerOnChange(box);
    control.markAsDirty();
    await c.stopEditing();
    expect(box).toHaveBeenCalledExactlyOnceWith('before', expect.anything());
    expect([c.dirty(), c.reading()]).toEqual([false, true]);
  });

  it('shows a date the API sends as a timestamp, and does not send it back unchanged as an edit', () => {
    svc.getSchema.mockReturnValue(of({
      ...SCHEMA,
      fields: [...SCHEMA.fields, {
        id: 'f3', entity_id: 'e1', name: 'joined_on', display_name: 'Joined On',
        field_type: 'date', options: null, sort_order: 2, is_required: false,
      }],
    }));
    const stored = record('before', 3);
    svc.get.mockReturnValue(of({ ...stored, data: { ...stored.data, joined_on: '2026-10-17T00:00:00+00:00' } }));
    const c = editForm().componentInstance;

    // `<input type="date">` shows only `yyyy-mm-dd`; a timestamp leaves it empty.
    expect(c.form().get('joined_on')!.value).toBe('2026-10-17');

    const control = c.form().get('user_name')!;
    control.markAsDirty();
    control.setValue('typed');
    c.save();

    expect(svc.update.mock.calls.at(-1)![2]).toEqual({ user_name: 'typed' });
  });
});

// D-789 section 5 / D-791 rule 6 — business-rule policies applied live.
describe('a record that is read again', () => {
  const confirm = vi.fn((_: { title: string }) => Promise.resolve(true));
  let get: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    confirm.mockClear();
    get = vi.fn(() => of(record('before', 3)));
    TestBed.configureTestingModule({ imports: [TestFormComponent], providers: [
      ...pageProviders({}),
      { provide: EntityService, useValue: { getSchema: () => of(SCHEMA), get } },
      { provide: Router, useValue: { navigate: vi.fn(), url: '/', parseUrl: () => ({ queryParamMap: { get: () => null } }) } },
      { provide: LangService, useValue: words },
      { provide: Announcer, useValue: announcer },
      { provide: DialogService, useValue: { confirm } },
    ] });
  });

  /** The page of a record, and the same record as somebody else has changed it by now. */
  function open() {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.componentRef.setInput('id', 'rec-1');
    fixture.detectChanges();
    const form = fixture.componentInstance;
    const answer = new Subject<EntityRecord>();
    get.mockReturnValue(answer);
    const field = () => form.form().get('user_name')!;
    return {
      form, field, type: () => { form.edit(); field().markAsDirty(); field().setValue('typed'); },
      arrives: () => answer.next({ ...record('theirs', 4), data: { user_name: 'theirs', is_active: false } } as EntityRecord),
    };
  }

  // regression: whoever pressed "Edit" right after a save lost the first letters to the answer that was still on its way.
  it('keeps what somebody began to type while it was on its way', () => {
    const { form, field, type, arrives } = open();
    form.refresh();
    type();
    arrives();
    expect([field().value, form.form().get('is_active')!.value]).toEqual(['typed', false]);
    expect([form.savedValues()['user_name'], form.loadedVersion(), form.unsaved()]).toEqual(['theirs', 4, true]);
  });

  it('keeps what is typed after something was done to it here', () => {
    const { form, field, type, arrives } = open();
    type();
    form.readAgain();
    arrives();
    expect([field().value, form.loadedVersion(), form.dirty()]).toEqual(['typed', 4, true]);
  });

  // regression: the page still had "unsaved changes" when nothing of them was left.
  it('is as it is stored once somebody chose that, with everything on its page', () => {
    const { form, field, type, arrives } = open();
    const undo = vi.fn();
    form.saveWith({ changed: signal(true), fits: () => true, save: () => of(null), undo });
    type();
    form.reload();
    arrives();
    expect([field().value, form.dirty(), form.editing()]).toEqual(['theirs', false, true]);
    expect(undo).toHaveBeenCalledOnce();
  });

  it('asks first where nothing says what is lost', async () => {
    const { form, field, type, arrives } = open();
    const reload = () => TestBed.inject(CommandRegistry).commands().find(({ id }) => id === 'record.reload')!.run();
    type();
    get.mockClear();
    confirm.mockResolvedValueOnce(false);
    reload();
    await Promise.resolve();
    expect(confirm.mock.calls[0][0].title).toBe('xrmForm.discardAsk');
    expect(get).not.toHaveBeenCalled();
    reload();
    await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
    arrives();
    expect([field().value, form.unsaved()]).toEqual(['theirs', false]);
  });
});

describe('what is saved with a record without being a field of it', () => {
  let calls: string[];
  let svc: Record<'getSchema' | 'get' | 'update' | 'create', ReturnType<typeof vi.fn>>;
  const navigate = vi.fn();

  beforeEach(() => {
    calls = [];
    navigate.mockReset();
    const said = (what: string, answer: unknown) => vi.fn(() => { calls.push(what); return of(answer); });
    svc = {
      getSchema: vi.fn(() => of(SCHEMA)), get: vi.fn(() => of(record('before', 3))),
      update: said('update', record('after', 4)), create: said('create', { ...record('created', 0), id: 'rec-2' }),
    };
    TestBed.configureTestingModule({ imports: [TestFormComponent], providers: [
      ...pageProviders({}),
      { provide: EntityService, useValue: svc },
      { provide: Router, useValue: { navigate, url: '/', parseUrl: () => ({ queryParamMap: { get: () => null } }) } },
      { provide: LangService, useValue: words },
      { provide: Announcer, useValue: announcer },
      { provide: DialogService, useValue: { confirm: () => Promise.resolve(true) } },
    ] });
  });

  /** The lines of a document, as far as its page knows them. */
  function open(id: string | null, answers: { fits?: boolean; refused?: string } = {}) {
    const changed = signal(true);
    const part = {
      changed, fits: () => answers.fits ?? true, undo: vi.fn(() => changed.set(false)),
      save: vi.fn((record: string) => defer(() => {
        calls.push(`part of ${record}`);
        if (answers.refused) return throwError(() => ({ kind: 'validation', status: 422, message: answers.refused }));
        changed.set(false);
        return of(null);
      })),
    };
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
    const form = fixture.componentInstance;
    const stop = form.saveWith(part);
    form.edit();
    return { form, part, changed, stop, type: () => { const field = form.form().get('user_name')!; field.markAsDirty(); field.setValue('typed'); } };
  }

  it('is stored after the record, and only then is all of it saved', () => {
    const { form, type } = open('rec-1');
    type();
    expect(form.unsaved()).toBe(true);
    form.save();
    expect(calls).toEqual(['update', 'part of rec-1']);
    expect([form.justSaved(), form.unsaved(), form.reading()]).toEqual([true, false, true]);
  });

  it('is stored alone when the record itself is as it was', () => {
    const { form } = open('rec-1');
    expect([form.dirty(), form.canSave()]).toEqual([false, true]);
    form.save();
    expect(calls).toEqual(['part of rec-1']);
    expect(form.reading()).toBe(true);
  });

  it('keeps the record from being sent while something is wrong with it', () => {
    const { form, type } = open('rec-1', { fits: false });
    type();
    form.save();
    expect(calls).toEqual([]);
    expect(form.validationError()).toBe(true);
  });

  it('stays open when it is refused, with a new record at its own address', () => {
    const { form, part } = open(null, { refused: 'No price.' });
    form.save();
    expect(calls).toEqual(['create', 'part of rec-2']);
    expect(navigate).toHaveBeenCalledWith(['/xrm', 'entity', 'user_account', 'form'], { queryParams: { id: 'rec-2' } });
    expect([form.error(), form.justSaved(), form.dirty(), part.changed()]).toEqual(['No price.', false, false, true]);
  });

  it('goes back to what is stored when somebody stops editing', async () => {
    const { form, part } = open('rec-1');
    await form.stopEditing();
    expect(part.undo).toHaveBeenCalledOnce();
    expect(form.reading()).toBe(true);
  });

  it('is forgotten once it has left the page', () => {
    const { form, stop } = open('rec-1');
    stop();
    expect([form.unsaved(), form.canSave()]).toEqual([false, false]);
  });

  it('reads the record again only while nobody changes it', () => {
    const { form, changed } = open('rec-1');
    svc.get.mockClear();
    form.refresh();
    expect(svc.get).not.toHaveBeenCalled();
    changed.set(false);
    form.editing.set(false);
    form.refresh();
    expect(svc.get).toHaveBeenCalledOnce();
  });
});

describe('EngineFormBase — business rules (D-789)', () => {
  const RULE_SCHEMA = {
    id: 'e2',
    name: 'Deal',
    plural_name: 'Deals',
    relationships: [],
    fields: [
      {
        id: 'd1', entity_id: 'e2', name: 'status', display_name: 'Status',
        field_type: 'choice', options: { choices: ['open', 'closed'], multi: false },
        sort_order: 0, is_required: false,
      },
      {
        id: 'd2', entity_id: 'e2', name: 'amount', display_name: 'Amount',
        field_type: 'number', options: null, sort_order: 1, is_required: true,
      },
      {
        id: 'd3', entity_id: 'e2', name: 'notes', display_name: 'Notes',
        field_type: 'text', options: null, sort_order: 2, is_required: false,
      },
    ],
    business_rules: [
      {
        name: 'closed_lock', display_name: 'Closed deals',
        condition: { field: 'status', op: 'eq', value: 'closed' },
        policies: [{ type: 'disabled', field: 'amount' }, { type: 'disabled', field: 'notes' }],
      },
      {
        name: 'closed_hide', display_name: null,
        condition: { field: 'status', op: 'eq', value: 'closed' },
        policies: [{ type: 'hidden', field: 'notes' }],
      },
      {
        name: 'big', display_name: 'Big deals',
        condition: { field: 'amount', op: 'gt', value: 1000 },
        policies: [{ type: 'error', field: 'amount', message: 'Needs approval', severity: 'warning' }],
      },
    ],
  } as unknown as EntitySchema;

  const stored = {
    id: 'deal-1', entity_id: 'e2', row_version: 7,
    data: { status: 'open', amount: 500, notes: 'n' },
  } as unknown as EntityRecord;

  let svc: {
    getSchema: ReturnType<typeof vi.fn>;
    get:       ReturnType<typeof vi.fn>;
    update:    ReturnType<typeof vi.fn>;
    create:    ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    svc = {
      getSchema: vi.fn().mockReturnValue(of(RULE_SCHEMA)),
      get:       vi.fn().mockReturnValue(of(stored)),
      update:    vi.fn().mockReturnValue(of({
        ...stored, row_version: 8,
        warnings: [{ rule_id: 'r1', rule_name: 'Big deals', field: 'amount', message: 'Needs approval' }],
      })),
      create:    vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [TestFormComponent],
      providers: [
        ...pageProviders({}),
        { provide: EntityService, useValue: svc },
        {
          provide: Router,
          useValue: { navigate: vi.fn(), url: '/', parseUrl: () => ({ queryParamMap: { get: () => null } }) },
        },
        { provide: LangService, useValue: words },
        { provide: Announcer, useValue: announcer },
      ],
    });
  });

  function editDeal() {
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'deal');
    fixture.componentRef.setInput('id', 'deal-1');
    fixture.detectChanges();
    fixture.componentInstance.edit();
    fixture.detectChanges();
    return fixture;
  }

  it('locks fields live when the condition starts to hold, most restrictive wins', () => {
    const fixture = editDeal();
    const c = fixture.componentInstance;
    expect(c.fieldLock('amount')).toBeNull();
    expect(c.form().get('amount')!.enabled).toBe(true);

    c.form().get('status')!.setValue('closed');
    fixture.detectChanges();

    expect(c.isDisabled('amount')).toBe(true);
    expect(c.lockReason('amount')).toBe('Closed deals');
    // `hidden` (closed_hide) beats `disabled` (closed_lock); no display name → name.
    expect(c.isHidden('notes')).toBe(true);
    expect(c.lockReason('notes')).toBe('closed_hide');
    expect(c.form().get('amount')!.disabled).toBe(true);
    expect(c.form().get('notes')!.disabled).toBe(true);
  });

  it('resets a locked control to its stored value and leaves it out of the save payload', () => {
    const fixture = editDeal();
    const c = fixture.componentInstance;
    c.form().get('amount')!.setValue(900);
    c.form().get('status')!.markAsDirty();
    c.form().get('status')!.setValue('closed');
    fixture.detectChanges();

    expect(c.form().get('amount')!.value).toBe(500);
    c.save();
    const sent = svc.update.mock.calls[0][2] as Record<string, unknown>;
    expect(sent).toEqual({ status: 'closed' });
  });

  it('unlocks again when the condition stops holding', () => {
    const fixture = editDeal();
    const c = fixture.componentInstance;
    c.form().get('status')!.setValue('closed');
    fixture.detectChanges();
    c.form().get('status')!.setValue('open');
    fixture.detectChanges();
    expect(c.fieldLock('amount')).toBeNull();
    expect(c.form().get('amount')!.enabled).toBe(true);
  });

  it('flags a required field that is locked and empty', () => {
    svc.get.mockReturnValue(of({ ...stored, data: { status: 'closed', amount: null, notes: null } }));
    const c = editDeal().componentInstance;
    expect(c.isRequiredLocked('amount')).toBe(true);
    expect(c.isRequiredLocked('status')).toBe(false);
  });

  it('shows field-attached rule messages live', () => {
    const fixture = editDeal();
    const c = fixture.componentInstance;
    expect(c.ruleMessages('amount')).toEqual([]);
    c.form().get('amount')!.setValue(5000);
    fixture.detectChanges();
    expect(c.ruleMessages('amount')).toEqual([
      { message: 'Needs approval', severity: 'warning', ruleName: 'Big deals' },
    ]);
  });

  it('keeps the write warnings of a successful save (D-791 rule 6)', () => {
    const fixture = editDeal();
    const c = fixture.componentInstance;
    c.form().get('amount')!.markAsDirty();
    c.form().get('amount')!.setValue(5000);
    c.save();
    expect(c.saveWarnings()).toEqual([
      { rule_id: 'r1', rule_name: 'Big deals', field: 'amount', message: 'Needs approval' },
    ]);
  });

  it('maps a field_locked refusal to its field', () => {
    svc.update.mockReturnValue(throwError(() => ({
      kind: 'validation', status: 422, code: 'field_locked',
      message: "'amount' is locked by the rule 'Closed deals' and cannot be changed",
    })));
    const fixture = editDeal();
    const c = fixture.componentInstance;
    c.form().get('amount')!.markAsDirty();
    c.form().get('amount')!.setValue(600);
    c.save();
    expect(c.error()).toContain('locked by the rule');
    expect(c.serverFieldErrors().get('amount')).toContain('locked by the rule');
  });
});

describe('EngineFormBase — delete (AC5-T5)', () => {
  const navigate = vi.fn();
  const dialogs = { confirm: vi.fn(), prompt: vi.fn(), error: vi.fn() };
  let svc: Record<string, ReturnType<typeof vi.fn>>;
  const impact = (over: object = {}) => ({
    cascades: [], blocked_by: [], orphaned: [], hidden_dependents: false, reason_required: false, ...over,
  });

  function form(allowed: string[] | undefined, id: string | null = 'rec-1') {
    svc = {
      getSchema: vi.fn().mockReturnValue(of({ ...SCHEMA, allowed_actions: allowed })),
      get: vi.fn().mockReturnValue(of(record('before', 3))),
      deleteImpact: vi.fn().mockReturnValue(of(impact())),
      delete: vi.fn().mockReturnValue(of(undefined)),
    };
    navigate.mockReset();
    for (const f of Object.values(dialogs)) f.mockReset();
    TestBed.configureTestingModule({
      imports: [TestFormComponent],
      providers: [
        ...pageProviders({}),
        { provide: EntityService, useValue: svc },
        { provide: Router, useValue: { navigate, url: '/', parseUrl: () => ({ queryParamMap: { get: () => null } }) } },
        { provide: LangService, useValue: words },
        { provide: Announcer, useValue: announcer },
        { provide: DialogService, useValue: dialogs },
      ],
    });
    const fixture = TestBed.createComponent(TestFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    if (id) fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  it('is offered on an open record the caller may delete, never on a new one', () => {
    expect(form(['read', 'update', 'delete']).canDelete()).toBe(true);
    TestBed.resetTestingModule();
    expect(form(['read', 'update']).canDelete()).toBe(false);
    TestBed.resetTestingModule();
    expect(form(['read', 'create', 'delete'], null).canDelete()).toBe(false);
  });

  it('asks, deletes into the bin and goes back to the list', async () => {
    const c = form(['delete']);
    dialogs.confirm.mockResolvedValue(true);
    await c.remove();
    expect(svc['deleteImpact']).toHaveBeenCalledWith('user_account', ['rec-1']);
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger', message: 'xrmForm.deleteConfirm' }));
    expect(svc['delete']).toHaveBeenCalledWith('user_account', 'rec-1', { reason: undefined });
    expect(navigate).toHaveBeenCalledWith(entityListRoute('user_account'));
    expect(announcer.announce).toHaveBeenCalledWith('xrmForm.deleted');
  });

  it('sends nothing when the person cancels', async () => {
    const c = form(['delete']);
    dialogs.confirm.mockResolvedValue(false);
    await c.remove();
    expect(svc['delete']).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('says so when it cannot tell what goes along', async () => {
    const c = form(['delete']);
    svc['deleteImpact'].mockReturnValue(throwError(() => ({ kind: 'internal' })));
    dialogs.confirm.mockResolvedValue(false);
    await c.remove();
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'xrmForm.deleteConfirm recordList.delete.unchecked' }));
  });

  it('stops when other records still point at it, and asks a reason when one is required', async () => {
    const c = form(['delete']);
    svc['deleteImpact'].mockReturnValue(of(impact({ blocked_by: [{ entity: 'order', field: 'contact_ref', count: 2 }] })));
    await c.remove();
    expect(dialogs.error).toHaveBeenCalled();
    expect(svc['delete']).not.toHaveBeenCalled();

    svc['deleteImpact'].mockReturnValue(of(impact({ reason_required: true })));
    dialogs.prompt.mockResolvedValue('  duplicate entry  ');
    await c.remove();
    expect(svc['delete']).toHaveBeenCalledWith('user_account', 'rec-1', { reason: 'duplicate entry' });
  });
});
