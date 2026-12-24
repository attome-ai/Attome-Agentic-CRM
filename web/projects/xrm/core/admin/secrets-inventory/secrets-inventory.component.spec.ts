import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { SecretsAdminService } from '../data/services/secrets-admin.service';
import { SecretsInventoryComponent } from './secrets-inventory.component';

describe('SecretsInventoryComponent (Z1-T14)', () => {
  it('lists each secret with its use, state and age, and has no place for a value', async () => {
    const items = [
      { name: 'auth.jwt_secret', used_by: ['sessions', 'api_keys'], key_ids: ['k1', 'k0'], active_key_id: 'k1', active_since: '2025-01-01T00:00:00Z', age_days: 400, over_age: true, rotation: 'key_ring', set: true },
      { name: 'email.smtp_password', used_by: ['email'], key_ids: [], active_key_id: null, active_since: null, age_days: null, over_age: false, rotation: 'replace', set: false },
    ];
    TestBed.configureTestingModule({
      imports: [SecretsInventoryComponent],
      providers: [...pageProviders({}), { provide: SecretsAdminService, useValue: { secrets: () => of({ items, total: 2, page: 1, page_size: 200 }) } }],
    });
    const fixture = TestBed.createComponent(SecretsInventoryComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect([...root.querySelectorAll('thead th')].map(th => th.textContent?.trim())).toEqual(['name', 'usedBy', 'state', 'age', 'activeKey'].map(key => `secretsAdmin.${key}`));
    expect([...root.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent?.trim()))).toEqual([
      ['auth.jwt_secret', 'Sessions and Api keys', 'secretsAdmin.states.overAge', 'secretsAdmin.days 400 400', 'k1'],
      ['email.smtp_password', 'Email', 'secretsAdmin.states.unset', '—', '—'],
    ]);
  });
});
