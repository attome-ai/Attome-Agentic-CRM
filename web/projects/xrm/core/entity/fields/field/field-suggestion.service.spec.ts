import type { FieldSchema } from '@attome/xrm';
import { describe, expect, it } from 'vitest';
import { suggestedValue } from './field-suggestion.service';

const field = (field_type: FieldSchema['field_type'], options: unknown = null) => ({ field_type, options: options as FieldSchema['options'] });

describe('what the assistant proposes for a field', () => {
  it('becomes the kind of value the field stores', () => {
    expect(suggestedValue(field('text'), 'Al Noor Trading')).toBe('Al Noor Trading');
    expect(suggestedValue(field('currency'), 'SAR 25,000')).toBe(25000);
    expect(suggestedValue(field('date'), '2027-01-21, as agreed')).toBe('2027-01-21');
    expect(suggestedValue(field('rich_text'), 'One <b>\n\nTwo')).toBe('<p>One &lt;b&gt;</p><p>Two</p>');
  });

  it('finds a choice by its code or by its words, and refuses anything else', () => {
    const industry = field('choice', { choices: ['real_estate', 'retail'], option_labels: { retail: 'تجزئة' } });
    expect(suggestedValue(industry, 'Real estate')).toBe('real_estate');
    expect(suggestedValue(industry, 'تجزئة')).toBe('retail');
    expect(suggestedValue(industry, 'Farming')).toBeUndefined();
    const tags = field('choice', { choices: ['new', 'hot'], multi: true });
    expect(suggestedValue(tags, 'hot, cold')).toEqual(['hot']);
  });

  it('refuses a text for a number, and any field it cannot fill', () => {
    expect(suggestedValue(field('number'), 'many')).toBeUndefined();
    expect(suggestedValue(field('lookup'), 'Al Noor')).toBeUndefined();
  });
});
