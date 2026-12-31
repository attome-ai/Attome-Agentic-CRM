import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { DeferBlockState, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testChoice, testField, testLink } from '../../../../testing/list';
import { recordProviders } from '../../../../testing/record';
import { XrmFieldVisibleDirective } from '../../business-rules/field-visible.directive';
import { EngineFormBase, type XrmFormTabDef } from '../xrm-form.base';
import { XrmAsideDirective } from './xrm-aside.directive';
import { XrmBaseFormComponent } from './xrm-base-form.component';
import { XrmTabDirective } from './xrm-tab.directive';

const FIELDS = [
  testField('name', 'text', { display_name: 'Name' }), testChoice('status', ['open', 'closed']),
  testField('colour_code', 'text', { display_name: 'Colour code', is_custom: true }), testField('due_date', 'date', { display_name: 'Due' }),
];

/** A minimal entity form on the base form: one slot of each kind. */
@Component({
  selector: 'xrm-test-widget-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective, XrmFieldVisibleDirective],
  template: `
    <xrm-base-form [form]="this" [formGroup]="form()" idPrefix="widget"
                   [saveDisabled]="locked()" [saveLabel]="saveLabelKey()" [readOnly]="readOnlyMode()" [ready]="!waits()">
      <ng-template xrmTab="main">
        <p data-testid="main-body">main</p>
        <details data-testid="fold"><summary>More</summary><input id="name" data-testid="name-input" formControlName="name" /></details>
        <span *xrmFieldVisible="'name'" data-testid="name-probe">probe</span>
      </ng-template>
      <span xrmRecordMark data-testid="mark">mark</span>
      <span xrmHeaderMeta data-testid="meta">meta</span>
      <button xrmHeaderActions type="button" data-testid="extra-action">extra</button>
      <button xrmMoreActions type="button" role="menuitem" data-testid="more-action">more</button>
      <div xrmOperations data-testid="ops">ops</div>
      <ng-template xrmTab="versions" lazy><p data-testid="versions-body">versions</p></ng-template>
      <ng-template xrmTab="undeclared"><p data-testid="undeclared-body">never</p></ng-template>
      @if (besides()) { <ng-template xrmAside><p data-testid="beside">beside</p></ng-template> }
    </xrm-base-form>
  `,
})
class TestWidgetFormComponent extends EngineFormBase {
  readonly locked = signal(false);
  readonly saveLabelKey = signal<string | null>(null);
  readonly readOnlyMode = signal(false);
  readonly besides = signal(false);
  readonly kept = signal(false);
  readonly waits = signal(false);
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'main', label: 'Main', icon: 'las la-list-alt' },
      { id: 'versions', label: 'Colours', icon: 'las la-code-branch' },
      { id: 'notes', label: 'Jottings', icon: 'las la-sticky-note' },
      ...(this.kept() ? [{ id: 'timeline', label: 'Timeline', icon: 'las la-stream' }] : []),
    ];
  }
}

describe('XrmBaseFormComponent (D-773)', () => {
  function render(id: string | null = null, schema: Partial<EntitySchema> = {}, answers: Record<string, () => Observable<unknown>> = {}, more: Record<string, unknown> = {}) {
    const record = recordProviders({ entity: 'widget', name: 'Widget', fields: FIELDS, data: { name: 'Alpha', status: 'open', ...more }, schema }, answers);
    TestBed.configureTestingModule({ imports: [TestWidgetFormComponent], providers: record.providers });
    const fixture = TestBed.createComponent(TestWidgetFormComponent);
    fixture.componentRef.setInput('name', 'widget');
    fixture.componentRef.setInput('id', id);
    document.body.append(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const part = <T extends HTMLElement = HTMLElement>(name: string) => el.querySelector<T>(`[data-testid="${name}"]`);
    return {
      fixture, host: fixture.componentInstance, el, part, asked: record.asked, patch: record.patch,
      say: (name: string) => part(name)?.textContent?.replace(/\s+/g, ' ').trim(),
      tabs: () => [...el.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.replace(/\s+/g, ' ').trim()),
      press: (name: string) => { part(name)!.click(); fixture.detectChanges(); },
      type: (value: string) => {
        const input = part<HTMLInputElement>('name-input')!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      },
    };
  }

  describe('a new record', () => {
    it('shows only what is needed to fill it in', () => {
      const { say, part, tabs } = render();
      expect(say('record-title')).toBe('xrmForm.newOf Widget');
      expect(say('entity-edit-cancel')).toBe('xrmForm.cancel');
      expect(say('entity-edit-submit')).toBe('xrmForm.save');
      expect(part('entity-edit')).toBeNull();
      expect(part('record-state')).toBeNull();
      // Notes and the other tabs every record has need a saved one.
      expect(tabs()).toEqual(['Main', 'Colours']);
    });
  });

  describe('a saved record', () => {
    it('opens to be read, with its state and one button to change it', () => {
      const { say, part, tabs } = render('r1');
      expect(say('record-title')).toBe('Alpha');
      expect(say('record-state')).toBe('Open');
      expect(say('entity-edit')).toBe('xrmForm.edit');
      expect(part('entity-edit-submit')).toBeNull();
      expect(tabs()).toEqual(['Main', 'Colours', 'Jottings']);
    });

    it('counts the days to its deadline: plainly at first, as a warning near its end, and past it', () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T09:00:00Z') });
      try {
        const left = (due_date: string, status = 'open') => {
          TestBed.resetTestingModule();
          const { part, say } = render('r1', {}, {}, { due_date, status });
          return [say('days-left'), part('days-left')?.querySelector<HTMLElement>('.chip')?.dataset['tone']];
        };
        expect(left('2027-01-22')).toEqual(['(in 30 days)', undefined]);
        expect(left('2026-12-24')).toEqual(['tomorrow', 'warning']);
        expect(left('2026-12-20')).toEqual(['3 days ago', 'danger']);
        // Far away, or over: the day alone.
        expect(left('2027-12-22')).toEqual([undefined, undefined]);
        expect(left('2026-12-20', 'closed')).toEqual([undefined, undefined]);
      } finally { vi.useRealTimers(); }
    });

    it('turns to the fields with Edit, and back once the change is saved', () => {
      const { say, part, press, type, patch } = render('r1');
      press('entity-edit');
      expect(part('entity-edit')).toBeNull();
      expect(document.activeElement).toBe(part('name-input'));
      expect(part<HTMLButtonElement>('entity-edit-submit')!.disabled).toBe(true);
      type('Beta');
      press('entity-edit-submit');
      expect(patch.mock.calls.map(call => call[1])).toEqual([{ name: 'Beta' }]);
      expect(say('record-title')).toBe('Beta');
      expect(part('entity-edit')).not.toBeNull();
    });

    it('goes back to reading with Cancel', () => {
      const { part, press } = render('r1');
      press('entity-edit');
      press('entity-edit-cancel');
      expect(part('entity-edit')).not.toBeNull();
    });

    it('says when it is gone, may not be seen, or could not be read', () => {
      const failing = (status: number, kind: string) => render('r1', {}, { '/api/v1/widget/r1': () => throwError(() => ({ status, kind, message: 'x' })) });
      expect(failing(404, 'not_found').part('record-not-found')).not.toBeNull();
      TestBed.resetTestingModule();
      expect(failing(403, 'forbidden').part('message-denied')).not.toBeNull();
      TestBed.resetTestingModule();
      const { asked, part, press } = failing(500, 'internal');
      expect(part('message-error')?.textContent).toContain('words for the error');
      const reads = asked.length;
      press('try-again');
      expect(asked.length).toBeGreaterThan(reads);
    });
  });

  it('shows nothing of the record while its form still waits for something', () => {
    const { fixture, host, part, tabs } = render('r1');
    host.waits.set(true);
    fixture.detectChanges();
    expect([!!part('message-loading'), !!part('main-body'), tabs()]).toEqual([true, false, []]);
    host.waits.set(false);
    fixture.detectChanges();
    expect([!!part('message-loading'), !!part('main-body')]).toEqual([false, true]);
  });

  it('says in a tab\'s name how many there are in it, and counts again once it was left', () => {
    let notes = 2;
    const { fixture, host, tabs } = render('r1', {}, { 'post /api/v1/query/execute': () => of({ data: { records: [], total: notes }, metadata: {} }) });
    fixture.detectChanges();
    expect(tabs()).toEqual(['Main', 'Colours', 'Jottings 2']);
    host.selectTab('notes');
    fixture.detectChanges();
    notes = 3;
    host.selectTab('main');
    fixture.detectChanges();
    fixture.detectChanges();
    expect(tabs()).toEqual(['Main', 'Colours', 'Jottings 3']);
  });

  describe('beside a record', () => {
    function beside(set: (form: TestWidgetFormComponent) => void, id: string | null = 'r1') {
      const page = render(id);
      set(page.host);
      page.fixture.detectChanges();
      return page;
    }

    it('stands what its form puts there, while it is read and on its first tab', () => {
      const { fixture, host, part, press, el } = beside(form => form.besides.set(true));
      expect(part('record-aside')?.textContent).toContain('beside');
      expect(el.querySelector('.record-body')?.classList).toContain('with-aside');
      host.selectTab('versions');
      fixture.detectChanges();
      expect(part('record-aside')).toBeNull();
      expect(el.querySelector('.record-body')?.classList).not.toContain('with-aside');
      host.selectTab('main');
      fixture.detectChanges();
      press('entity-edit');
      expect(part('record-aside')).toBeNull();
      press('entity-edit-cancel');
      expect(part('beside')).not.toBeNull();
    });

    it('stands what comes next and what happened last, where that is kept', async () => {
      const { fixture, part, asked } = beside(form => form.kept.set(true));
      expect(part('record-aside')).not.toBeNull();
      expect(asked).toContain('/api/v1/widget/r1/timers');
      for (const block of await fixture.getDeferBlocks()) await block.render(DeferBlockState.Complete);
      expect(part('record-latest')).not.toBeNull();
    });

    it('stands nothing when there is nothing to put there, or no record yet', () => {
      expect(beside(() => undefined).part('record-aside')).toBeNull();
      TestBed.resetTestingModule();
      expect(beside(form => { form.besides.set(true); form.kept.set(true); }, null).part('record-aside')).toBeNull();
    });
  });

  it('asks what stands above a record only of a type whose records stand in a tree', () => {
    const asks = (...links: FieldSchema[]) => {
      TestBed.resetTestingModule();
      return render('r1', { fields: [...FIELDS, ...links] }).asked.includes('/api/v1/widget/r1/ancestors');
    };
    const [parent, replaced] = [testLink('parent_ref', 'widget'), testLink('replaced_by_ref', 'widget')];
    expect(asks()).toBe(false);
    expect(asks(parent)).toBe(true);
    // Of several links to its own type the server walks the one that is marked, and refuses when none is.
    expect(asks(parent, replaced)).toBe(false);
    expect(asks({ ...parent, options: { ...parent.options, hierarchy: true } as FieldSchema['options'] }, replaced)).toBe(true);
  });

  it('puts the form\'s own parts where they belong', () => {
    const { el, part } = render('r1');
    expect(el.querySelector('.record-name [data-testid="mark"]')).not.toBeNull();
    expect(el.querySelector('.page-header [data-testid="meta"]')).not.toBeNull();
    expect(el.querySelector('.page-actions > [data-testid="extra-action"]')).not.toBeNull();
    expect(el.querySelector('xrm-record-tools [role="menu"] [data-testid="more-action"]')).not.toBeNull();
    expect(part('ops')).not.toBeNull();
    expect(el.querySelector('#widget-panel-main [data-testid="main-body"]')).not.toBeNull();
    expect(part('undeclared-body')).toBeNull();
  });

  it('keeps the other tabs hidden, and draws a lazy one once it is opened', () => {
    const { fixture, host, el, part } = render();
    const panel = el.querySelector<HTMLElement>('#widget-panel-versions')!;
    expect(panel.hidden).toBe(true);
    expect(part('versions-body')).toBeNull();
    expect(el.querySelector('#widget-tab-versions')?.getAttribute('aria-controls')).toBe('widget-panel-versions');
    host.selectTab('versions');
    fixture.detectChanges();
    expect(panel.hidden).toBe(false);
    expect(part('versions-body')).not.toBeNull();
    expect(el.querySelector<HTMLElement>('#widget-panel-main')?.hidden).toBe(true);
  });

  it('shows the fields a customer added under the first tab', () => {
    expect(render().part('added-fields')?.querySelector('label')?.textContent).toContain('Colour code');
  });

  it('shows one message at a time: conflict, then error, then validation', () => {
    const { fixture, host, el, part } = render();
    const shown = () => ['version-conflict-alert', 'record-error', 'entity-validation-alert'].filter(name => part(name));
    host.validationError.set(true);
    host.error.set('boom');
    host.conflict.set(true);
    fixture.detectChanges();
    expect(shown()).toEqual(['version-conflict-alert']);
    host.conflict.set(false);
    fixture.detectChanges();
    expect(shown()).toEqual(['record-error']);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('boom');
    host.error.set(null);
    fixture.detectChanges();
    expect(shown()).toEqual(['entity-validation-alert']);
  });

  it('goes to the first field at fault, also on another tab and in a folded section', () => {
    const { fixture, host, part } = render();
    host.selectTab('versions');
    host.form().get('name')!.setErrors({ required: true });
    fixture.detectChanges();
    host.validationError.set(true);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(host.activeTab()).toBe('main');
    expect(part<HTMLDetailsElement>('fold')!.open).toBe(true);
    expect(document.activeElement).toBe(part('name-input'));
  });

  it('names every field that keeps it from being saved, marks each, and leads to it', () => {
    const missing = { is_custom: true, is_required: true };
    const { fixture, host, el, part, say } = render(null, { fields: [
      ...FIELDS, testLink('keeper_ref', 'user_account', { ...missing, display_name: 'Keeper' }), testField('checked_at', 'date_time', { ...missing, display_name: 'Checked' }),
    ] });
    const redraw = () => { fixture.detectChanges(); fixture.detectChanges(); };
    host.save();
    redraw();
    expect(say('entity-validation-alert')).toBe('xrmForm.fixFields Keeper Checked');
    expect([...el.querySelectorAll('[data-invalid]')].map(field => field.getAttribute('data-field'))).toEqual(['keeper_ref', 'checked_at']);
    expect(document.activeElement?.id).toBe('keeper_ref');
    part('entity-validation-alert')!.querySelectorAll('button')[1].click();
    redraw();
    expect(document.activeElement?.id).toBe('checked_at');
    host.form().patchValue({ keeper_ref: 'u1' });
    redraw();
    expect(say('entity-validation-alert')).toBe('xrmForm.fixFields Checked');
    host.form().patchValue({ checked_at: '2027-01-04T09:00:00Z' });
    redraw();
    expect(part('entity-validation-alert')).toBeNull();
  });

  it('applies the form\'s extra save guard and its own words on the button', () => {
    const { fixture, host, part, say } = render();
    expect(part<HTMLButtonElement>('entity-edit-submit')!.disabled).toBe(false);
    host.locked.set(true);
    host.saveLabelKey.set('widgetForm.publish');
    fixture.detectChanges();
    expect(part<HTMLButtonElement>('entity-edit-submit')!.disabled).toBe(true);
    expect(say('entity-edit-submit')).toBe('widgetForm.publish');
  });

  it('a read-only form has nothing that changes the record', () => {
    const { fixture, host, part } = render('r1');
    host.readOnlyMode.set(true);
    fixture.detectChanges();
    expect(part('entity-edit')).toBeNull();
    expect(part('entity-edit-submit')).toBeNull();
  });

  it('saves on its own submit, not on one of a form inside it', () => {
    const { host, el } = render();
    const save = vi.spyOn(host, 'save').mockImplementation(() => undefined);
    const outer = el.querySelector('form')!;
    const inner = document.createElement('form');
    outer.append(inner);
    inner.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(save).not.toHaveBeenCalled();
    outer.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('saves with the keys', () => {
    const { host, el } = render();
    const save = vi.spyOn(host, 'save').mockImplementation(() => undefined);
    const press = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    el.querySelector('form')!.dispatchEvent(press);
    expect(save).toHaveBeenCalledTimes(1);
    expect(press.defaultPrevented).toBe(true);
  });

  it('marks the first tab while something is not saved', () => {
    const { el, type } = render();
    expect(el.querySelector('[data-testid="unsaved-dot"]')).toBeNull();
    type('Beta');
    expect(el.querySelector('#widget-tab-main [data-testid="unsaved-dot"]')).not.toBeNull();
    expect(el.querySelector('#widget-tab-versions [data-testid="unsaved-dot"]')).toBeNull();
  });

  it('binds the form\'s own fields to its values, and leaves the checks to it', () => {
    const { host, el, type } = render();
    type('Beta');
    expect(host.form().get('name')?.value).toBe('Beta');
    expect(el.querySelector('form')!.hasAttribute('novalidate')).toBe(true);
  });

  // D-789 section 5: the base form provides XRM_FIELD_POLICY to its projected content.
  it('hides a field a business rule hides, in projected content too', () => {
    expect(render().part('name-probe')).not.toBeNull();
    TestBed.resetTestingModule();
    const { fixture, host, part } = render(null, {
      business_rules: [{ name: 'always_hide', display_name: null, condition: { all: [] }, policies: [{ type: 'hidden', field: 'name' }] }],
    } as unknown as Partial<EntitySchema>);
    fixture.detectChanges();
    expect(part('name-probe')).toBeNull();
    expect(host.form().get('name')?.disabled).toBe(true);
  });

  // D-791 rule 6: write warnings reach the form.
  it('shows the warnings of the last save', () => {
    const { fixture, host, part } = render();
    host.saveWarnings.set([{ rule_id: 'r', rule_name: 'Big deals', message: 'Needs approval' }]);
    fixture.detectChanges();
    expect(part('rule-warnings')?.getAttribute('role')).toBe('status');
    expect(part('rule-warnings')?.textContent).toContain('Needs approval');
    expect(part('rule-warnings')?.textContent).toContain('fieldPolicy.byRule Big deals');
  });

  it('tells what came of an action until it is closed', () => {
    const { fixture, part, el } = render('r1');
    const frame = fixture.debugElement.children[0].componentInstance as XrmBaseFormComponent;
    frame.outcome.set({ tone: 'good', text: 'Copied.' });
    fixture.detectChanges();
    expect(part('record-outcome')?.textContent).toContain('Copied.');
    el.querySelector<HTMLButtonElement>('[data-testid="record-outcome"] button')!.click();
    fixture.detectChanges();
    expect(part('record-outcome')).toBeNull();
  });

  it('has a way back to the list', () => {
    const { el } = render('r1');
    expect(el.querySelector('.page-crumb a')?.getAttribute('href')).toBe('/xrm/entity/widget/list');
    expect(el.querySelector('.page-crumb a')?.textContent).toBe('Widgets');
  });
});
