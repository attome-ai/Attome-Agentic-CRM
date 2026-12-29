import { describe, expect, it } from 'vitest';
import { plainName } from './plain-name';

describe('plainName', () => {
  it('writes a name we ship as a sentence', () => {
    expect(plainName('Notice Deadline')).toBe('Notice deadline');
    expect(plainName('Vendor Compliance Document')).toBe('Vendor compliance document');
    expect(plainName('Date of Birth')).toBe('Date of birth');
    expect(plainName('Sign-In Count')).toBe('Sign-in count');
    expect(plainName('Parent Asset (Component Of)')).toBe('Parent asset (component of)');
    expect(plainName('Renewal Term (months)')).toBe('Renewal term (months)');
    expect(plainName('Invoice Amount currency')).toBe('Invoice amount currency');
  });

  it('keeps short forms, languages and names', () => {
    expect(plainName('VAT Number')).toBe('VAT number');
    expect(plainName('Record Id')).toBe('Record ID');
    expect(plainName('S2S Access Log')).toBe('S2S access log');
    expect(plainName('Allow S2S Client')).toBe('Allow S2S client');
    expect(plainName('Plan B')).toBe('Plan B');
    expect(plainName('Arabic Name')).toBe('Arabic name');
    expect(plainName('Name (Arabic)')).toBe('Name (Arabic)');
    expect(plainName('Description In English')).toBe('Description in English');
    expect(plainName('WhatsApp Number')).toBe('WhatsApp number');
    expect(plainName('Opted In to WhatsApp')).toBe('Opted in to WhatsApp');
  });

  it('leaves what somebody wrote, and names of one word', () => {
    expect(plainName('Contracts signed by Legal')).toBe('Contracts signed by Legal');
    expect(plainName('Name')).toBe('Name');
    expect(plainName('جدار الشركة')).toBe('جدار الشركة');
    expect(plainName('')).toBe('');
  });
});
