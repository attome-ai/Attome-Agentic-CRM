import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminService } from '../data/services/admin.service';
import { EntitySettingsComponent, effective, labelCounts, presetValues, settingsCommands } from './entity-settings.component';
import { pageProviders } from '../../../testing/page-providers';

const ENTITIES = [
  { id: 'e-deal', name: 'Deal', logicalname: 'deal' },
  { id: 'e-account', name: 'Account', logicalname: 'account' },
];

describe('entity settings helpers (A31-T5)', () => {
  it('mirrors the server presets', () => {
    expect(presetValues('light')).toMatchObject({ notes: true, search: true, activities: false, audit_level: 'off' });
    expect(presetValues('full')).toMatchObject({ offline: true, ai: true, audit_level: 'full' });
    expect(presetValues('standard')).toMatchObject({ activities: true, attribute_history: false, audit_level: 'changes' });
  });

  it('marks a switch set here over its preset', () => {
    const values = effective({ preset: 'light', switches: { offline: true, unknown: true } });
    expect(values['offline']).toEqual({ value: true, source: 'set_here' });
    expect(values['notes']).toEqual({ value: true, source: 'preset' });
    expect(values['unknown']).toBeUndefined();
  });

  it('writes the entity once, then only what changed', () => {
    expect(settingsCommands('e1', null, { preset: 'full' })).toEqual([
      { op: 'set', path: '/entity', value: 'e1' },
      { op: 'set', path: '/preset', value: 'full' },
    ]);
    const before = { entity: 'e1', preset: 'full', switches: {} };
    expect(settingsCommands('e1', before, { ...before })).toEqual([]);
    expect(settingsCommands('e1', before, { ...before, switches: { ai: false } })).toEqual([
      { op: 'set', path: '/switches', value: { ai: false } },
    ]);
  });

  it('counts labels most sensitive first', () => {
    const attrs = [{ sensitivity: 'internal' }, { sensitivity: 'secret' }, { sensitivity: 'internal' }];
    expect(labelCounts(attrs as never)).toEqual([{ label: 'secret', count: 1 }, { label: 'internal', count: 2 }]);
  });
});

describe('EntitySettingsComponent (A31-T5)', () => {
  function setUp(opts: { retentionRefused?: number; entity?: string } = {}) {
    const saveDraft = vi.fn(() => of({ id: 's2', version_no: 1, content_hash: 'h2', issues: [] }));
    const publish = vi.fn(() => of({ id: 's2', version_no: 1 }));
    const getAllPages = vi.fn((url: string) => {
      if (url.includes('entity_settings')) return of([{ id: 's1', name: 'deal' }]);
      if (url.includes('retention')) {
        return opts.retentionRefused
          ? throwError(() => apiErrorOf(opts.retentionRefused!, { error: 'x' }, null))
          : of([{ name: 'Old deals', entity_logicalname: 'deal', period_days: 365, action: 'purge', is_active: true }]);
      }
      return of([{ id: 'h1', entity_logicalname: 'deal', matter_reference: 'M-1' }]);
    });
    TestBed.configureTestingModule({
      imports: [EntitySettingsComponent],
      providers: [
        ...pageProviders({ getAllPages }),
        { provide: AdminService, useValue: {
          listEntities: () => of(ENTITIES),
          getEntity: () => of({ attributes: [{ sensitivity: 'personal' }, { sensitivity: 'internal' }] }),
        } },
        { provide: ModelService, useValue: {
          object: () => of({ content_hash: 'h1', doc: { entity: 'e-deal', preset: 'full', switches: { ai: false } } }),
          saveDraft,
          publish,
        } },
      ],
    });
    const fixture = TestBed.createComponent(EntitySettingsComponent);
    fixture.componentRef.setInput('entity', opts.entity);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const row = (name: string) => [...root.querySelectorAll('[data-testid="entity-settings"] tbody tr')].find(tr => tr.textContent?.includes(name)) as HTMLElement;
    const press = (el: Element | null) => { (el as HTMLElement).click(); fixture.detectChanges(); };
    return { fixture, root, row, press, saveDraft, publish };
  }

  it('compares every record type with what it really uses', () => {
    const { row } = setUp();
    // full preset with AI turned off here
    expect(row('Deal').querySelectorAll('.la-check').length).toBe(7);
    expect(row('Account').textContent).toContain('entitySettings.presets.standard');
  });

  it('opens a record type beside the table, and saves a change as a draft, then publishes it', () => {
    const { fixture, root, row, press, saveDraft, publish } = setUp();
    press(row('Deal').querySelector('[data-testid="settings-change"]'));
    expect(root.querySelector('[data-label="personal"]')).not.toBeNull();
    expect(root.querySelector('[data-retention-rule]')?.textContent).toContain('entitySettings.retentionRule.purge 365');
    expect(root.querySelector('[data-switch="ai"] [data-set-here]')).not.toBeNull();
    const save = root.querySelector('[data-testid="settings-save"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    press(root.querySelector('[data-switch="offline"] input'));
    expect(save.disabled).toBe(false);
    root.querySelector('#record-type-settings')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(saveDraft).toHaveBeenCalledWith('entity_settings', 's1', 'h1', null, [
      { op: 'set', path: '/switches', value: { ai: false, offline: false } },
    ]);
    expect(publish).toHaveBeenCalledWith('entity_settings', 's1');
    expect(root.querySelector('[data-testid="settings-panel"][open]')).toBeNull();
    expect(root.querySelector('[data-testid="settings-saved"]')?.textContent).toContain('Deal');
    expect(row('Deal').querySelectorAll('.la-check').length).toBe(6);
  });

  it('opens the record type its address names, and says so when retention rules may not be seen', () => {
    const { root } = setUp({ retentionRefused: 403, entity: 'deal' });
    expect(root.querySelector('[data-testid="settings-panel"]')).not.toBeNull();
    expect(root.querySelector('[data-retention-hidden]')).not.toBeNull();
  });

  it('claims nothing about its protection when that could not be read', () => {
    const opts = { retentionRefused: 500, entity: 'deal' };
    const { root, press } = setUp(opts);
    expect(root.querySelector('[data-protection]')).toBeNull();
    opts.retentionRefused = 0;
    press(root.querySelector('[data-testid="try-again"]'));
    expect(root.querySelector('[data-retention-rule]')).not.toBeNull();
  });
});
