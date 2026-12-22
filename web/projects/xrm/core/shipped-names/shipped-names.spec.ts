import { describe, expect, it } from 'vitest';
import { shippedArabic } from './shipped-names';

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
