import { describe, expect, it } from 'vitest';
import { choiceText, dayOf, isDayField } from './choice-label';

describe('choiceText', () => {
  it('writes a stored code as words', () => {
    expect(choiceText('in_progress', null, 'en')).toBe('In progress');
    expect(choiceText('draft', undefined, 'en')).toBe('Draft');
  });

  it('spells the short names of things the way people do', () => {
    expect(['sms', 'whatsapp', 'it_request', 'sent_to_erp', 'google_review'].map(code => choiceText(code, null, 'en')))
      .toEqual(['SMS', 'WhatsApp', 'IT request', 'Sent to ERP', 'Google review']);
  });

  it('prefers the field label, then the shared Arabic one', () => {
    expect(choiceText('draft', { draft: 'Not sent yet' }, 'ar')).toBe('Not sent yet');
    expect(choiceText('draft', null, 'ar')).toBe('مسودة');
    expect(choiceText('constructor', null, 'ar')).toBe('Constructor');
  });

  it('leaves a value that is not a code alone', () => {
    expect(choiceText('Net 30', null, 'en')).toBe('Net 30');
    expect(choiceText('SAR', null, 'en')).toBe('SAR');
  });
});

describe('day fields', () => {
  it('knows a day field by its name', () => {
    for (const name of ['due_date', 'ordered_on', 'valid_until', 'date', 'date_of_birth', 'period_start', 'notice_deadline', 'review_by']) expect(isDayField(name)).toBe(true);
    for (const name of ['created_at', 'position', 'meeting_start', 'version', 'scheduled_start', 'created_by', 'last_login']) expect(isDayField(name)).toBe(false);
  });

  it('reads the day of a midnight UTC value only', () => {
    expect(dayOf('2026-12-22T00:00:00Z')).toBe('2026-12-22');
    expect(dayOf('2026-12-22T00:00:00+00:00')).toBe('2026-12-22');
    expect(dayOf('2026-12-22')).toBe('2026-12-22');
    expect(dayOf('2026-12-22T09:30:00Z')).toBeNull();
    expect(dayOf(null)).toBeNull();
  });
});
