import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { describe, expect, it } from 'vitest';

import { type Levels, type Rights, RightsWords, openLevels, reachOf, withOwn } from './levels';

const levels = (some: Partial<Levels>): Levels => ({ ...openLevels(), ...some });
const rights = (codes: string[], some: Partial<Levels> | null = null, more: Partial<Rights> = {}): Rights => ({
  granted: new Map(codes.map(code => [code, { id: code, conditions: 0 }])), levels: new Map(some ? [['lead', levels(some)]] : []), follows: false, ...more,
});

describe('how far a right reaches', () => {
  it('is every record until a level narrows it, and nothing without the permission', () => {
    expect(reachOf(rights(['lead.read']), 'lead', 'see')).toMatchObject({ level: 3 });
    expect(reachOf(rights(['lead.read']), 'lead', 'change')).toMatchObject({ level: null });
    expect(reachOf(rights(['lead.read'], { read_access_level: 2 }), 'lead', 'see')).toMatchObject({ level: 2 });
    expect(reachOf(rights(['lead.read'], { read_access_level: 2 }), 'account', 'see')).toMatchObject({ level: null });
  });

  it('counts the records people own, and those of whoever reports to them', () => {
    const own = withOwn(levels({ read_access_level: 0 }), 'read', 'own');
    expect(reachOf(rights(['lead.read'], own), 'lead', 'see')).toMatchObject({ level: 0, own: 'own' });
    expect(reachOf(rights(['lead.read'], withOwn(own, 'read', 'under')), 'lead', 'see')).toMatchObject({ own: 'under' });
    expect(withOwn(withOwn(own, 'read', 'under'), 'read', 'no')).toMatchObject({ read_owner_visible: false, read_owner_subtree: false });
  });

  it('hands over and shares as far as it changes, unless it has a level of its own', () => {
    expect(reachOf(rights(['lead.update'], { write_access_level: 1 }), 'lead', 'hand')).toMatchObject({ level: 1, like: 'change' });
    expect(reachOf(rights(['lead.update'], { write_access_level: 1, assign_access_level: 2 }), 'lead', 'hand')).toMatchObject({ level: 2, like: null });
    expect(reachOf(rights(['lead.update'], { assign_access_level: 0 }), 'lead', 'hand')).toMatchObject({ level: null });
  });

  it('exports and changes many only once that is given', () => {
    expect(reachOf(rights(['lead.read']), 'lead', 'export')).toMatchObject({ level: null });
    expect(reachOf(rights(['lead.read'], { export_access_level: 2 }), 'lead', 'export')).toMatchObject({ level: 2 });
  });

  // regression: roles from before both had levels were shown as not allowed to export at all.
  it('exports as far as it sees in a role that has no levels for it', () => {
    const old = { follows: true };
    expect(reachOf(rights(['lead.read'], { read_access_level: 2 }, old), 'lead', 'export')).toMatchObject({ level: 2, like: 'see' });
    expect(reachOf(rights(['lead.read', 'lead.bulk'], { write_access_level: 1 }, old), 'lead', 'many')).toMatchObject({ level: 1, like: 'change' });
  });

  it('says when a condition narrows it', () => {
    const some: Rights = { ...rights([]), granted: new Map([['lead.read', { id: 'g', conditions: 2 }]]) };
    expect(reachOf(some, 'lead', 'see').some).toBe(true);
  });

  it('is put into words', () => {
    TestBed.configureTestingModule({ providers: [{ provide: LangService, useValue: { translate: (key: string) => key } }] });
    const words = TestBed.inject(RightsWords);
    expect(words.of({ level: null, own: 'no', like: null })).toBe('rights.no');
    expect(words.of({ level: 3, own: 'own', like: null })).toBe('rights.level.3');
    expect(words.of({ level: 1, own: 'own', like: null })).toBe('rights.level.1, rights.own.own');
    expect(words.of({ level: 0, own: 'under', like: null })).toBe('rights.onlyOwn.under');
    expect(words.of({ level: 2, own: 'no', like: 'change' })).toBe('rights.like.change');
  });
});
