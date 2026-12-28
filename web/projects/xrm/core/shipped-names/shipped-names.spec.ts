import { describe, expect, it } from 'vitest';
import { shippedArabic, shippedList } from './shipped-names';

const invoice = { english: 'Invoice', label: 'فاتورة' };

describe('shippedArabic', () => {
  it('gives a shipped name its Arabic', () => {
    expect(shippedArabic('Pipeline Board')).toBe('لوحة المراحل');
    expect(shippedArabic('SLA Attainment % (Last 90 Days)')).toBe('نسبة تحقيق مستوى الخدمة (آخر 90 يومًا)');
    expect(shippedArabic('Users')).toBe('المستخدمون');
  });

  it("names a default list after its record type's Arabic name", () => {
    expect(shippedArabic('Active Invoices', invoice)).toBe('فاتورة: السجلات النشطة');
    expect(shippedArabic('Inactive Invoice', invoice)).toBe('فاتورة: السجلات غير النشطة');
    expect(shippedArabic('Active Company', { english: 'Company', label: 'شركة' })).toBe('شركة: السجلات النشطة');
  });

  it('leaves a name a person gave', () => {
    expect(shippedArabic('Riyadh invoices', invoice)).toBeNull();
    expect(shippedArabic('Active Riyadh invoices', invoice)).toBeNull();
    expect(shippedArabic('constructor')).toBeNull();
  });
});

describe('shippedList', () => {
  it('names a default list after what is in it', () => {
    expect(shippedList('Active Invoice', invoice, 'Invoices')).toBe('Active invoices');
    expect(shippedList('Inactive Company', { english: 'Company' }, 'Companies')).toBe('Inactive companies');
    expect(shippedList('All SLA Policy', { english: 'SLA Policy' }, 'SLA Policies')).toBe('All SLA policies');
  });

  it('leaves every other name, and one whose type is not known yet', () => {
    expect(shippedList('Riyadh invoices', invoice, 'Invoices')).toBe('Riyadh invoices');
    expect(shippedList('Active Riyadh invoices', invoice, 'Invoices')).toBe('Active Riyadh invoices');
    expect(shippedList('Active Invoice', null, 'Invoices')).toBe('Active Invoice');
  });
});
