import { describe, expect, it } from 'vitest';

import { newId } from './new-id';

describe('newId', () => {
  it('makes a version 7 id that sorts by time', () => {
    expect(newId(0x0123456789ab)).toMatch(/^01234567-89ab-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newId(0).startsWith('00000000-0000-7')).toBe(true);
    expect(newId(1) < newId(2)).toBe(true);
    expect(newId(1)).not.toBe(newId(1));
  });
});
