import { TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testChoice, testField } from '../../../../testing/list';
import { recordProviders } from '../../../../testing/record';
import { RecordHistoryChange, RecordHistoryField, RecordTimelineService } from '../timeline/record-timeline.service';
import { RecordHistoryPanelComponent, together } from './record-history-panel.component';

function field(field_name: string, old_value: string | null, new_value: string | null, part: Partial<RecordHistoryField> = {}): RecordHistoryField {
  return {
    field_name, display_name: null, field_type: 'text', old_value, new_value, old_display_value: null, new_display_value: null, old_lookup_name: null,
    new_lookup_name: null, masked: false, ...part,
  };
}

function change(audit_id: string, fields: RecordHistoryField[], part: Partial<RecordHistoryChange> = {}): RecordHistoryChange {
  return {
    audit_id, changed_on: '2026-09-23T10:00:00Z', operation: 'updated', group_id: `change:${audit_id}`, actor: 'user', user_id: null, user_display_name: 'Ann',
    source: 'api', fields, ...part,
  } as RecordHistoryChange;
}

describe('together', () => {
  it('makes one entry of a save written down in steps, each field from its first value to its last', () => {
    const [save, other] = together([
      change('b', [field('status', 'sent', 'paid')], { group_id: 'run:1' }),
      change('a', [field('status', 'draft', 'sent'), field('total', null, '5')], { group_id: 'run:1' }),
      change('c', []),
    ]);
    expect(save.fields.map(one => [one.field_name, one.old_value, one.new_value])).toEqual([['status', 'draft', 'paid'], ['total', null, '5']]);
    expect(other.audit_id).toBe('c');
  });

  it('keeps what was done differently apart', () => {
    expect(together([change('b', [], { group_id: 'run:1', operation: 'soft_deleted' }), change('a', [], { group_id: 'run:1' })])).toHaveLength(2);
  });
});

describe('RecordHistoryPanelComponent', () => {
  async function open(answer: (entity: string, id: string, cursor: string | null) => Observable<unknown>) {
    const history = vi.fn(answer);
    const { providers } = recordProviders({ entity: 'quote', name: 'Quote', fields: [testField('name', 'text', { display_name: 'Name' }), testChoice('status', ['draft', 'sent'])] });
    TestBed.configureTestingModule({ imports: [RecordHistoryPanelComponent], providers: [...providers, { provide: RecordTimelineService, useValue: { history } }] });
    const fixture = TestBed.createComponent(RecordHistoryPanelComponent);
    fixture.componentRef.setInput('entityName', 'quote');
    fixture.componentRef.setInput('recordId', 'r1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const rows = () => [...page.querySelectorAll('[data-testid="history-field"]')].map(row => row.textContent?.replace(/\s+/g, ' ').trim());
    return { fixture, history, page, rows };
  }

  it('shows each field by its name, from what it held to what it holds, and hides what is sensitive', async () => {
    const { page, rows } = await open(() => of({ items: [change('a', [field('name', 'Old', 'New'), field('status', 'draft', 'sent'), field('salary', null, null, { masked: true })])] }));
    expect([...page.querySelectorAll('dt')].map(name => name.textContent)).toEqual(['Name', 'status', 'Salary']);
    expect(rows()).toEqual(['Old New', 'Draft Sent', 'recordHistory.masked']);
    expect(page.querySelector('.row-note')?.textContent).toContain('Ann');
  });

  it('leaves out what stayed the same, and a save that changed nothing', async () => {
    const { page, rows } = await open(() => of({ items: [change('a', [field('name', 'Same', 'Same'), field('status', null, 'draft')]), change('b', [field('name', 'Same', 'Same')]), change('c', [])] }));
    expect(page.querySelectorAll('[data-testid="history-change"]')).toHaveLength(1);
    expect(rows()).toEqual(['Draft']);
  });

  it('says a flow made it only when one did', async () => {
    const { page } = await open(() => of({ items: [
      change('a', [field('name', 'A', 'B')], { group_id: 'run:1' }),
      change('b', [field('name', 'C', 'A')], { group_id: 'run:2', source: 'workflow' }),
    ] }));
    expect([...page.querySelectorAll('[data-testid="history-group"]')].map(one => one.textContent)).toEqual(['recordHistory.group_run']);
  });

  it('shows eight fields of a long save until the rest is asked for', async () => {
    const { fixture, page, rows } = await open(() => of({ items: [change('a', Array.from({ length: 11 }, (_, at) => field(`field_${at}`, null, `${at}`)))] }));
    expect(rows()).toHaveLength(8);
    page.querySelector<HTMLButtonElement>('[data-testid="history-all-fields"]')!.click();
    fixture.detectChanges();
    expect(rows()).toHaveLength(11);
  });

  it('asks for the next page with the returned cursor and puts it below', async () => {
    const { fixture, history, page, rows } = await open((_entity, _id, cursor) =>
      of(cursor ? { items: [change('b', [field('name', '', 'First')])] } : { items: [change('a', [field('name', 'First', 'Second')])], next_cursor: 'CUR' }));
    page.querySelector<HTMLButtonElement>('[data-testid="history-load-more"]')!.click();
    fixture.detectChanges();
    expect(history).toHaveBeenLastCalledWith('quote', 'r1', 'CUR');
    expect(rows()).toEqual(['First Second', 'First']);
    expect(page.querySelector('[data-testid="history-load-more"]')).toBeNull();
  });

  it('says so when nothing was ever changed', async () => {
    const { page } = await open(() => of({ items: [] }));
    expect(page.querySelector('[data-testid="history-empty"]')).not.toBeNull();
  });
});
