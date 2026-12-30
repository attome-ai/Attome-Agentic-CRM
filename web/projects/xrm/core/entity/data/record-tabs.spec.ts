import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NEVER } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { RecordTabPanelsComponent } from '../record-tabs/record-tab-panels.component';
import { recordTabDefs, RECORD_TAB_IDS, withGoldenTab, withoutConsent } from './record-tabs';
import type { XrmFormTabDef } from '../base/xrm-form.base';

const echo = (key: string) => key;

describe('recordTabDefs', () => {
  it('returns every record tab, in the generic form order, for an ordinary entity', () => {
    // F6-T17 and D6-T10: the Fulfilment tab is a sales order's only, Lines an opportunity's.
    // D7-T7: Team and Splits are an opportunity's too.
    // D3-T3: Convert is a lead's only.
    const opportunityOnly = ['lines', 'team', 'splits'];
    expect(recordTabDefs('contact', echo).map(t => t.id))
      .toEqual(RECORD_TAB_IDS.filter(id => id !== 'fulfilment' && id !== 'convert' && id !== 'whitespace' && id !== 'segment' && !opportunityOnly.includes(id)));
    expect(recordTabDefs('order', echo).map(t => t.id))
      .toEqual(RECORD_TAB_IDS.filter(id => id !== 'convert' && id !== 'whitespace' && id !== 'segment' && id !== 'nurture' && !opportunityOnly.includes(id)));
    // D6-T10: the Lines tab is an opportunity's only.
    expect(recordTabDefs('opportunity', echo).map(t => t.id))
      .toEqual(RECORD_TAB_IDS.filter(id => id !== 'fulfilment' && id !== 'convert' && id !== 'whitespace' && id !== 'segment' && id !== 'nurture'));
    expect(recordTabDefs('lead', echo).map(t => t.id))
      .toEqual(RECORD_TAB_IDS.filter(id => id !== 'fulfilment' && id !== 'whitespace' && id !== 'segment' && !opportunityOnly.includes(id)));
    // D27-T2: the Whitespace tab is an account plan's only.
    expect(recordTabDefs('account_plan', echo).map(t => t.id)).toContain('whitespace');
    // E7-T12: the Segment tab is a marketing list's only.
    expect(recordTabDefs('marketing_list', echo).map(t => t.id)).toContain('segment');
    expect(recordTabDefs('contact', echo).map(t => t.id)).not.toContain('segment');
    // E9-T11: the Nurture tab is a lead's and a contact's.
    expect(recordTabDefs('lead', echo).map(t => t.id)).toContain('nurture');
    expect(recordTabDefs('account', echo).map(t => t.id)).not.toContain('nurture');
  });

  it('resolves labels through the translate function', () => {
    const tabs = recordTabDefs('contact', key => `T(${key})`, ['notes']);
    expect(tabs).toEqual([{ id: 'notes', label: 'T(xrmForm.tabs.notes)', icon: 'las la-sticky-note' }]);
  });

  it('hides each tab on its own entity', () => {
    expect(recordTabDefs('attome_document', echo).map(t => t.id)).not.toContain('documents');
    expect(recordTabDefs('note', echo).map(t => t.id)).not.toContain('notes');
    expect(recordTabDefs('activity', echo).map(t => t.id)).not.toContain('activities');
    expect(recordTabDefs('tag_category', echo).map(t => t.id)).not.toContain('tags');
    expect(recordTabDefs('tag_item', echo).map(t => t.id)).not.toContain('tags');
  });

  it('asks for consent only where somebody can be written to or called (E27)', () => {
    const shown = (fields?: string[]) => withoutConsent(recordTabDefs('contact', echo), fields?.map(name => ({ name }))).map(tab => tab.id);
    expect(shown(['full_name', 'email'])).toContain('consent');
    expect(shown(['name', 'phone'])).toContain('consent');
    expect(shown(['number', 'delivery_phone', 'do_not_email'])).not.toContain('consent');
    expect(shown(undefined), 'while its fields are not known').not.toContain('consent');
    expect(shown(['number'])).toEqual(shown(['email']).filter(id => id !== 'consent'));
  });

  it('adds the golden record tab to a master entity with record tabs only (L1-T9)', () => {
    const tabs = recordTabDefs('account', echo);
    expect(withGoldenTab(tabs, true, echo).at(-1)).toEqual({ id: 'golden', label: 'xrmForm.tabs.golden', icon: 'las la-fingerprint' });
    expect(withGoldenTab(tabs, false, echo)).toBe(tabs);
    const general = [{ id: 'general', label: 'General', icon: 'las la-list-alt' }];
    expect(withGoldenTab(general, true, echo)).toBe(general);
    expect(RECORD_TAB_IDS).not.toContain('golden');
  });

  it('restricts to `include` but keeps the canonical order', () => {
    const ids = recordTabDefs('service_ticket', echo, ['relationships', 'notes', 'documents']).map(t => t.id);
    expect(ids).toEqual(['documents', 'notes', 'relationships']);
  });
});

@Component({
  selector: 'xrm-record-tabs-host',
  standalone: true,
  imports: [RecordTabPanelsComponent],
  template: `<xrm-record-tab-panels [entityName]="'contact'" [recordId]="recordId()" [tabs]="tabs" [activeTab]="active()" idPrefix="demo" />`,
})
class HostComponent {
  readonly recordId = signal<string | null>('rec-1');
  readonly tabs: XrmFormTabDef[] = [
    { id: 'details', label: 'Details', icon: '' }, ...recordTabDefs('contact', echo, ['documents', 'notes', 'timeline']),
  ];
  readonly active = signal('details');
}

describe('RecordTabPanelsComponent', () => {
  function mount() {
    const asked = vi.fn((_path: string) => NEVER);
    TestBed.configureTestingModule({ imports: [HostComponent], providers: pageProviders({ get: asked, post: asked }) });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const drawn = () => [...el.querySelectorAll<HTMLElement>('[role="tabpanel"]')].map(panel => (panel.hidden ? `(${panel.id})` : panel.id));
    /** Opens a tab and waits for its code. */
    const open = async (tab: string, part: string) => {
      fixture.componentInstance.active.set(tab);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.querySelector(`#demo-panel-${tab} ${part}`)).not.toBeNull();
      }, { timeout: 4000 });
    };
    return { host: fixture.componentInstance, fixture, el, asked, drawn, open };
  }

  it('asks for nothing its reader has not looked at', () => {
    const { asked, drawn } = mount();
    expect(drawn()).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('draws a tab once it is opened, and keeps what was typed in it', async () => {
    const { el, drawn, open } = mount();
    await open('notes', 'xrm-notes-panel');
    expect(drawn()).toEqual(['demo-panel-notes']);
    expect(el.querySelector('#demo-panel-notes')!.getAttribute('aria-labelledby')).toBe('demo-tab-notes');
    await open('documents', 'attome-document-folder-browser');
    expect(drawn()).toEqual(['demo-panel-documents', '(demo-panel-notes)']);
  });

  it('reads the timeline anew each time it is opened', async () => {
    const { host, fixture, asked, drawn, open } = mount();
    const reads = () => asked.mock.calls.filter(([path]) => path.endsWith('/contact/rec-1/timeline')).length;
    await open('timeline', '[data-testid="record-timeline"]');
    const first = reads();
    expect(first).toBeGreaterThan(0);
    host.active.set('details');
    fixture.detectChanges();
    expect(drawn()).toEqual([]);
    await open('timeline', '[data-testid="record-timeline"]');
    expect(reads()).toBe(2 * first);
  });

  // regression: a half-written note or answer in the timeline was gone after a look at another tab.
  it('keeps the timeline while something half-written stands in it', async () => {
    const { host, fixture, el, drawn, open } = mount();
    const note = () => el.querySelector<HTMLTextAreaElement>('[data-testid="timeline-form-text"]');
    await open('timeline', '[data-testid="record-timeline"]');
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-add-note"]')!.click();
    fixture.detectChanges();
    note()!.value = 'Wants a quote';
    note()!.dispatchEvent(new Event('input'));
    host.active.set('details');
    fixture.detectChanges();
    expect(drawn()).toEqual(['(demo-panel-timeline)']);
    await open('timeline', '[data-testid="record-timeline"]');
    expect(note()!.value).toBe('Wants a quote');
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-form-save"]')!.click();
    note()!.value = '';
    note()!.dispatchEvent(new Event('input'));
    host.active.set('details');
    fixture.detectChanges();
    expect(drawn()).toEqual([]);
  });

  it('has nothing to show for a record that is not saved yet', () => {
    const { host, fixture, drawn } = mount();
    host.recordId.set(null);
    host.active.set('notes');
    fixture.detectChanges();
    expect(drawn()).toEqual([]);
  });
});
