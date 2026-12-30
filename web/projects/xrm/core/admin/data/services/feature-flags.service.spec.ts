import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { FeatureFlagsService } from './feature-flags.service';

describe('FeatureFlagsService', () => {
  it('knows nothing until it is answered, and asks again after a refusal', () => {
    const answers = { down: true };
    const get = vi.fn(() => (answers.down ? throwError(() => ({ kind: 'internal' })) : of({ flags: { 'scan.enabled': true } })));
    TestBed.configureTestingModule({ providers: pageProviders({ get }) });
    const flags = TestBed.inject(FeatureFlagsService);
    expect([flags.known(), flags.isOn('scan.enabled')]).toEqual([false, false]);

    flags.ensureLoaded();
    expect([flags.known(), flags.problem()?.kind]).toEqual([false, 'internal']);

    answers.down = false;
    flags.ensureLoaded();
    expect([flags.known(), flags.problem(), flags.isOn('scan.enabled')]).toEqual([true, null, true]);

    flags.ensureLoaded();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
