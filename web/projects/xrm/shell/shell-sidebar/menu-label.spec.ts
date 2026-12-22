import { describe, expect, it } from 'vitest';
import { menuIcon, menuLabel } from './menu-label';

describe('menu entries', () => {
  it('draws a bare icon name with the solid weight, and a missing icon with a plain one', () => {
    expect(menuIcon('la-truck', true)).toBe('las la-truck');
    expect(menuIcon('las la-home', false)).toBe('las la-home');
    expect(menuIcon(null, true)).toBe('las la-folder');
    expect(menuIcon('', false)).toBe('las la-list');
  });

  it('translates the built-in names and leaves the others', () => {
    expect(menuLabel('Users', 'ar')).not.toBe('Users');
    expect(menuLabel('Users', 'en')).toBe('Users');
    expect(menuLabel('Our own list', 'ar')).toBe('Our own list');
  });
});
