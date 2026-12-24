import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { testField } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { AiCapabilityPackFormComponent } from './ai-capability-pack-form.component';

describe('The form of a pack of actions', () => {
  it('keeps the ticked actions as the text they are stored as', async () => {
    const record = recordProviders({ entity: 'ai_capability_pack', name: 'Pack', fields: [testField('name'), testField('action_ids')], data: { name: 'Support', action_ids: '["record.get"]' } }, {
      '/api/v1/actions': () => of({ items: [{ id: 'record.get', risk: 'Read' }, { id: 'record.update', risk: 'Reversible' }] }),
    });
    TestBed.configureTestingModule({ providers: record.providers });
    const page = await openInTest(AiCapabilityPackFormComponent, { name: 'ai_capability_pack', id: 'r1' });
    const ticked = () => page.find<HTMLInputElement>('[data-pick="record.get"]');
    expect(ticked().checked).toBe(true);
    // It opens to be read.
    expect(ticked().disabled).toBe(true);
    await page.press('[data-testid="entity-edit"]');
    expect(ticked().disabled).toBe(false);
    await page.press('[data-pick="record.update"]');
    await page.press('[data-pick="record.get"]');
    await page.submit('form');
    expect(record.patch.mock.calls.at(-1)?.[1]).toEqual({ action_ids: '["record.update"]' });
  });
});
