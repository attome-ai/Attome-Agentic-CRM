import { describe, expect, it } from 'vitest';

import { countryChoices, countryCodes } from './countries';

describe('countries', () => {
  it('are today’s, by code', () => {
    const codes = countryCodes();
    expect(codes).toEqual(expect.arrayContaining(['SA', 'AE', 'EG', 'GB', 'US']));
    for (const gone of ['EU', 'SU', 'YU', 'DD', 'ZZ']) expect(codes).not.toContain(gone);
  });

  it('are named in the reader’s language', () => {
    expect(countryChoices('en').find(country => country.value === 'SA')?.label).toBe('Saudi Arabia');
    expect(countryChoices('ar').find(country => country.value === 'EG')?.label).toBe('مصر');
  });
});
