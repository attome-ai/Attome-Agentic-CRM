import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EMPTY, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTOME_CONFIG } from '@attome/base';
import type { EntitySchema } from '@attome/xrm';
import { EntityService, FileUploadService, ImageUploadComponent, XrmBaseFormComponent, RecordTabPanelsComponent } from '@attome/xrm/core/entity';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';
import { UserSecurityPanelComponent } from '../user-security-panel/user-security-panel.component';
import { UserFormComponent } from './user-form.component';
import { pageProviders } from '../../../../../../testing/page-providers';

// Regression coverage for the audit's finding 2b (AUDIT-2026-09-20 §2).
//
// `EngineFormBase.save()` routes a 409 to `conflict.set(true)` and deliberately
// does NOT set `error()` — the operator is meant to get a reload affordance,
// not a generic red banner. This template rendered `@if (error())` only, so a
// stale `row_version` on an admin editing a user produced *no UI at all*: the
// spinner stopped, the button returned to "Update", and the edit was silently
// discarded.
//
// These assert the rendered DOM, not the signal: a test that only checked
// `component.conflict()` would have passed against the broken template, since
// the signal was always being set correctly. The `data-testid` hooks match the
// generic dispatcher's own conflict banner and `e2e/tests/version-conflict.spec.ts`.
const SCHEMA: EntitySchema = {
  id: 'e1',
  name: 'User',
  logical_name: 'user_account',
  fields: [
    {
      id: 'f1', entity_id: 'e1', name: 'name', display_name: 'Name',
      field_type: 'text', options: null, sort_order: 0, is_required: false,
    },
  ],
  relationships: [],
} as unknown as EntitySchema;

const RECORD = { id: 'rec-1', data: { name: 'Ada' }, row_version: 3 };

const ALERT = '[data-testid="version-conflict-alert"]';
const RELOAD = '[data-testid="version-conflict-reload"]';

// Every other `EntityService` method the blanked side panels reach on init
// (NotesPanel calls `list`, related grids call `listRelated`, ...). Inert
// rather than shaped: these tests are about the conflict banner, and a stub
// that emits makes each panel parse a response nobody asked it for.
const INERT_ENTITY_SERVICE_METHODS = [
  'bulkStatus', 'bulkUpdate', 'delete', 'exportRecords', 'exportStatus', 'hardDelete',
  'invalidateSchema', 'linkRelated', 'list', 'listRelated', 'listTransitions',
  'lookupSearch', 'restore', 'transition', 'unlinkRelated',
] as const;

function inertEntityServiceMethods(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of INERT_ENTITY_SERVICE_METHODS) out[m] = vi.fn().mockReturnValue(EMPTY);
  return out;
}

// The form's side panels (documents, notes, related grids, ...) fetch on init
// and are not what these tests are about; blanking their templates keeps the
// component under test rendering its OWN real template -- which is where the
// conflict banner lives and is therefore the only thing worth asserting here.
// D-773: the record tabs render inside <xrm-base-form>; each panel has its own
// spec and fetches on init, so a stub with the same selector and inputs
// stands in for them here.
@Component({ selector: 'xrm-record-tab-panels', standalone: true, template: '' })
class RecordTabPanelsStubComponent {
  readonly entityName = input.required<string>();
  readonly recordId   = input<string | null>(null);
  readonly tabs       = input.required<XrmFormTabDef[]>();
  readonly activeTab  = input.required<string>();
  readonly idPrefix   = input('entity');
}

function stubRecordTabs(): void {
  TestBed.overrideComponent(XrmBaseFormComponent, {
    remove: { imports: [RecordTabPanelsComponent] },
    add: { imports: [RecordTabPanelsStubComponent] },
  });
}

function blankSidePanels(): void {
  for (const cmp of [ImageUploadComponent, JoinedRecordsComponent, UserSecurityPanelComponent]) {
    TestBed.overrideComponent(cmp, { set: { template: '' } });
  }
  stubRecordTabs();
}

/** A server that never answers. */
function inertApi() {
  const never = () => vi.fn().mockReturnValue(EMPTY);
  return { get: never(), getAllPages: never(), post: never(), put: never(), patch: never(), delete: never() };
}

const files = { getDownloadUrl: vi.fn().mockReturnValue(of({ download_url: 'https://files.test/ada.png' })) };

describe('UserFormComponent — version-conflict surfacing', () => {
  let svc: {
    getSchema: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    svc = {
      getSchema: vi.fn().mockReturnValue(of(SCHEMA)),
      get: vi.fn().mockReturnValue(of(RECORD)),
      update: vi.fn(),
      create: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [UserFormComponent],
      providers: [
        { provide: EntityService, useValue: { ...inertEntityServiceMethods(), ...svc } },
        { provide: FileUploadService, useValue: files },
        // EMPTY, not a shape: what is around the form asks too, and a stub
        // that emits makes it parse a response it never asked for.
        ...pageProviders(inertApi()),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
      ],
    });
  });

  /** An edit-mode form with a dirty control, i.e. one that `canSave()` allows. */
  function renderDirty() {
    blankSidePanels();
    const fixture = TestBed.createComponent(UserFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    fixture.componentRef.setInput('id', 'rec-1');
    fixture.detectChanges();
    fixture.componentInstance.edit();
    const control = fixture.componentInstance.form().get('name');
    control!.setValue('Ada Lovelace');
    control!.markAsDirty();
    fixture.componentInstance.form().updateValueAndValidity();
    fixture.detectChanges();
    return fixture;
  }

  it('renders no conflict alert before a save is attempted', () => {
    const fixture = renderDirty();
    expect(fixture.nativeElement.querySelector(ALERT)).toBeNull();
  });

  it('renders the conflict alert and a reload control when a save 409s', () => {
    const fixture = renderDirty();
    svc.update.mockReturnValue(throwError(() => ({ kind: 'version_conflict', message: 'stale row_version' })));

    fixture.componentInstance.save();
    fixture.detectChanges();

    expect(fixture.componentInstance.conflict()).toBe(true);
    const alert = fixture.nativeElement.querySelector(ALERT);
    expect(alert, 'a version conflict must be visible to the operator').not.toBeNull();
    expect(alert.getAttribute('role')).toBe('alert');
    expect(fixture.nativeElement.querySelector(RELOAD), 'the operator needs a recovery path').not.toBeNull();
  });

  it('does not silently swallow the 409 into the generic error banner path', () => {
    const fixture = renderDirty();
    svc.update.mockReturnValue(throwError(() => ({ kind: 'version_conflict', message: 'stale row_version' })));

    fixture.componentInstance.save();
    fixture.detectChanges();

    // The exact defect: `error()` stays null on a version conflict, so a
    // template with only an `@if (error())` branch renders nothing at all.
    expect(fixture.componentInstance.error()).toBeNull();
    expect(fixture.nativeElement.querySelector(ALERT)).not.toBeNull();
  });

  it('clears the alert when the operator uses the reload control', () => {
    const fixture = renderDirty();
    svc.update.mockReturnValue(throwError(() => ({ kind: 'version_conflict', message: 'stale row_version' })));
    fixture.componentInstance.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector(ALERT)).not.toBeNull();

    svc.get.mockReturnValue(of({ ...RECORD, row_version: 4 }));
    fixture.nativeElement.querySelector(RELOAD).click();
    fixture.detectChanges();

    expect(svc.get).toHaveBeenCalledWith('user_account', 'rec-1');
    expect(fixture.componentInstance.conflict()).toBe(false);
    expect(fixture.nativeElement.querySelector(ALERT)).toBeNull();
  });

  it('still shows the generic error banner for a non-conflict failure', () => {
    const fixture = renderDirty();
    svc.update.mockReturnValue(throwError(() => ({ kind: 'validation', message: 'Email is required.' })));

    fixture.componentInstance.save();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector(ALERT)).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('words for the error');
  });
});

// The live `user_account` schema (GET /api/v1/schema, 2026-09-27),
// so these exercise the controls a real deployment renders.
function field(name: string, field_type: string, options: unknown = null) {
  return {
    id: `f-${name}`, entity_id: 'e1', name, display_name: name,
    field_type, options, sort_order: 0, is_required: false,
  };
}

const LIVE_SCHEMA = {
  id: 'e1', name: 'User', logical_name: 'user_account', relationships: [],
  fields: [
    field('auth_type', 'number'), field('currency', 'number'), field('email', 'text'),
    field('is_active', 'bool'), field('language', 'number'), field('last_login', 'date_time'),
    field('locale', 'text'), field('max_page_size', 'number'), field('phone', 'text'),
    field('status', 'choice', { choices: ['online', 'away', 'busy', 'offline'], multi: false }),
    field('theme', 'text'), field('timezone', 'text'), field('user_name', 'text'),
  ],
} as unknown as EntitySchema;

describe('UserFormComponent — content', () => {
  let svc: { getSchema: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    svc = {
      getSchema: vi.fn().mockReturnValue(of(LIVE_SCHEMA)),
      get: vi.fn().mockReturnValue(of({
        id: 'rec-1', row_version: 1,
        data: { email: 'ada@example.com', user_name: 'ada', is_active: true, timezone: null, last_login: '2026-09-01T08:00:00Z' },
      })),
      update: vi.fn().mockReturnValue(EMPTY),
      create: vi.fn().mockReturnValue(EMPTY),
    };
    TestBed.configureTestingModule({
      imports: [UserFormComponent],
      providers: [
        { provide: EntityService, useValue: { ...inertEntityServiceMethods(), ...svc } },
        { provide: FileUploadService, useValue: files },
        ...pageProviders(inertApi()),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
      ],
    });
  });

  function render(id: string | null, editing = true) {
    blankSidePanels();
    const fixture = TestBed.createComponent(UserFormComponent);
    fixture.componentRef.setInput('name', 'user_account');
    if (id) fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
    if (id && editing) { fixture.componentInstance.edit(); fixture.detectChanges(); }
    return fixture;
  }

  const el = (f: { nativeElement: HTMLElement }, sel: string) => f.nativeElement.querySelector<HTMLElement>(sel);

  it('renders no switch for is_active: the generic save drops that column', () => {
    const f = render('rec-1');
    expect(el(f, 'input[formcontrolname="is_active"]')).toBeNull();
  });

  it('renders no controls for preferences nothing applies', () => {
    const f = render('rec-1');
    for (const name of ['theme', 'language', 'currency', 'max_page_size', 'locale']) {
      expect(el(f, `[formcontrolname="${name}"]`), name).toBeNull();
    }
    expect(el(f, '#timezone')).not.toBeNull();
  });

  it('flags an address or a time zone that is none on the field itself', () => {
    const f = render('rec-1');
    const says = (name: string) => el(f, `attome-field-input:has(#${name}) [data-testid="field-check-error"]`)?.textContent?.trim();
    const set = (name: string, value: string) => {
      const ctrl = f.componentInstance.form().get(name)!;
      ctrl.setValue(value);
      ctrl.markAsTouched();
      f.componentRef.changeDetectorRef.markForCheck();
      f.detectChanges();
      return ctrl;
    };
    expect(set('email', 'not-an-email').valid).toBe(false);
    expect(says('email')).toBe('xrmForm.check.format.email');
    expect(set('timezone', 'Mars/Olympus').valid).toBe(false);
    expect(says('timezone')).toBe('xrmForm.check.timezone');
    expect(set('timezone', 'Asia/Dubai').valid).toBe(true);
    expect(set('timezone', '').valid).toBe(true);
  });

  it('explains a refused save instead of silently doing nothing', () => {
    const f = render('rec-1');
    const ctrl = f.componentInstance.form().get('email')!;
    ctrl.setValue('broken');
    ctrl.markAsDirty();
    f.componentInstance.form().updateValueAndValidity();
    f.detectChanges();
    f.componentInstance.save();
    f.detectChanges();
    expect(svc.update).not.toHaveBeenCalled();
    expect(el(f, '[data-testid="entity-validation-alert"]')!.getAttribute('role')).toBe('alert');
  });

  it('tells the admin how a new user will sign in', () => {
    const f = render(null);
    expect(el(f, '[data-testid="create-signin-note"]')!.textContent).toContain('userForm.createSignInNote');
    // The rest is about an account that exists.
    expect(f.componentInstance.tabs().map(t => t.id)).toEqual(['details']);
    expect(el(f, 'xrm-user-security-panel')).toBeNull();
  });

  it('mounts the security panel for an existing user, with last sign-in', () => {
    const f = render('rec-1');
    expect(el(f, 'xrm-user-security-panel')).not.toBeNull();
    expect(f.componentInstance.lastLogin()).toBe('2026-09-01T08:00:00Z');
  });

  it('has its own three tabs before the ones every record has', () => {
    const f = render('rec-1');
    expect(f.componentInstance.tabs().slice(0, 3).map(t => t.label)).toEqual(['userForm.tabs.details', 'userForm.tabs.access', 'userForm.tabs.settings']);
    expect(f.componentInstance.tabs().map(t => t.id)).toEqual(expect.arrayContaining(['notes', 'documents']));
  });

  it('heads the page with who it is, or with the address when there is no name', () => {
    const f = render('rec-1', false);
    expect(el(f, '[data-testid="record-title"]')!.textContent!.trim()).toBe('ada');
    svc.get.mockReturnValue(of({ id: 'rec-1', row_version: 2, data: { email: 'ada@example.com', user_name: null } }));
    f.componentInstance.reload();
    f.detectChanges();
    expect(el(f, '[data-testid="record-title"]')!.textContent!.trim()).toBe('ada@example.com');
  });

  it('follows the security panel when the account is deactivated', () => {
    const f = render('rec-1');
    f.componentInstance.accountActive.set(false);
    f.detectChanges();
    expect(el(f, '[data-testid="deactivated-notice"]')).not.toBeNull();
  });

  it('brings Details forward when Save is refused from another tab', () => {
    const f = render('rec-1');
    f.componentInstance.selectTab('access');
    const ctrl = f.componentInstance.form().get('email')!;
    ctrl.setValue('broken');
    ctrl.markAsDirty();
    f.componentInstance.form().updateValueAndValidity();
    f.detectChanges();
    f.componentInstance.save();
    f.detectChanges();
    expect(f.componentInstance.activeTab()).toBe('details');
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('offers no change of a deactivated account, which the save would refuse', () => {
    const f = render('rec-1', false);
    f.componentInstance.accountActive.set(false);
    f.detectChanges();
    expect(el(f, '[data-testid="entity-edit"]')).toBeNull();
    f.componentInstance.edit();
    f.componentInstance.form().get('phone')!.setValue('+971500000000');
    f.componentInstance.save();
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('marks the Details tab while it has unsaved changes', () => {
    const f = render('rec-1');
    expect(el(f, '[data-testid="unsaved-dot"]')).toBeNull();
    const ctrl = f.componentInstance.form().get('phone')!;
    ctrl.setValue('+971 50 000 0000');
    ctrl.markAsDirty();
    f.componentInstance.form().updateValueAndValidity();
    f.detectChanges();
    const tab = el(f, '#user-tab-details')!;
    expect(tab.querySelector('[data-testid="unsaved-dot"]')).not.toBeNull();
    expect(tab.textContent).toContain('xrmForm.unsavedChanges');
  });
});
