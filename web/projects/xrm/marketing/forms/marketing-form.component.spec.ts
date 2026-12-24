import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { testChoice, testField } from '../../testing/list';
import { openInTest } from '../../testing/page';
import { recordProviders } from '../../testing/record';
import { MarketingFormComponent } from './marketing-form.component';
import { type WebsiteForm, fieldMapOf, ownName, questionsOf, websiteCode } from './website-form';

const PERSON = [
  testField('full_name', 'text', { display_name: 'Full name', is_required: true }), testField('email', 'text', { display_name: 'Email' }), testChoice('country', ['SA', 'AE']),
  testField('score', 'number'), testChoice('topics', ['a', 'b'], true), testField('id_number', 'text', { is_read_only: true }),
];

async function open(data: Record<string, unknown>, purposes: unknown[] | null = [{ key: 'newsletter', description: 'Our newsletter' }, { key: 'product_news' }]) {
  const record = recordProviders({
    entity: 'marketing_form', name: 'Marketing Form', data: { name: 'Webinar', target_entity: 'contact', capture_utm: true, ...data },
    fields: [testField('name'), testChoice('target_entity', ['lead', 'contact']), testField('field_map'), testField('consent_purposes'), testField('is_published', 'bool'), testField('capture_utm', 'bool')],
  }, {
    '/api/v1/schema/contact': () => of({ id: 'e2', name: 'contact', plural_name: 'Contacts', fields: PERSON, relationships: [] }),
    'post /api/v1/query/execute': () => (purposes ? of({ data: { records: purposes, total: purposes.length } }) : throwError(() => ({ kind: 'forbidden', status: 403, message: '' }))),
  });
  TestBed.configureTestingModule({ providers: record.providers });
  const page = await openInTest(MarketingFormComponent, { name: 'marketing_form', id: 'r1' });
  const save = async () => { await page.submit('form'); return record.patch.mock.calls.at(-1)?.[1]; };
  return { ...page, ...record, save };
}

describe('a marketing form (E10-T2)', () => {
  // regression: fields were typed by their code names, and visitors saw those code names.
  it('asks in the marketer’s words, and offers the fields a visitor can fill', async () => {
    const page = await open({ field_map: '{"Your email":"email"}' });
    expect(page.has('[data-testid="add-question"]')).toBe(false);
    expect(page.text('[data-question="email"]')).toContain('Your email');
    await page.press('[data-testid="entity-edit"]');
    await page.press('[data-testid="add-question"]');
    expect([...document.querySelectorAll('[role="option"]')].map(one => one.getAttribute('data-value'))).toEqual(['full_name', 'country']);
    await page.choose('add-question', 'full_name');
    await page.type('[data-question="full_name"] input', 'What is your name?', 'change');
    await page.press('[data-question="full_name"] [data-up]');
    expect(await page.save()).toEqual({ field_map: '{"What is your name?":"full_name","Your email":"email"}' });
  });

  it('says what keeps people from sending it', async () => {
    const page = await open({ field_map: '{"Country":"country","Old":"fax"}' });
    expect(page.has('[data-check="email"]')).toBe(true);
    expect(page.text('[data-check="needs"]')).toContain('Full name');
    expect(page.text('[data-question="fax"]')).toContain('marketingForm.gone');
  });

  it('ticks what visitors may agree to, by its words', async () => {
    const page = await open({ consent_purposes: 'newsletter, retired_one' });
    expect(page.text('[data-part="consent"]')).toContain('Product news');
    expect(page.find<HTMLInputElement>('[data-purpose="newsletter"]').checked).toBe(true);
    await page.press('[data-testid="entity-edit"]');
    await page.press('[data-purpose="retired_one"]');
    await page.press('[data-purpose="product_news"]');
    expect(await page.save()).toEqual({ consent_purposes: 'newsletter,product_news' });
  });

  it('leaves the purposes as a text for whoever may not read them', async () => {
    expect((await open({ consent_purposes: 'newsletter' }, null)).has('[data-purpose]')).toBe(false);
  });

  it('shows the code for a website, and that the form still has to be published', async () => {
    const page = await open({ field_map: '{"Your email":"email","Country":"country"}', consent_purposes: 'newsletter' });
    expect(page.has('[data-testid="website-panel"] [data-testid="not-published"]')).toBe(true);
    const code = page.text('[data-testid="form-code"]');
    expect(code).toContain('/api/v1/marketing/forms/r1/submit');
    expect(code).toContain('<input type="checkbox" name="consent_newsletter" value="on"> Our newsletter');
    expect(code).toContain('<option value="SA">');
  });
});

describe('the code for a website', () => {
  const form: WebsiteForm = {
    origin: 'https://crm.example.com', id: 'f1', utm: true, purposes: [], texts: { send: 'Send', thanks: 'Thanks', failed: 'Failed </script>' },
    questions: [{ name: 'Your "email"', kind: 'email', required: true, choices: [] }],
  };
  it('sends to this deployment, and nothing in a text can end the script', () => {
    const code = websiteCode(form);
    expect(code).toContain('<input name="Your &quot;email&quot;" type="email" required>');
    expect(code).toContain('"https://crm.example.com/api/v1/marketing/forms/f1/submit"');
    expect(code).toContain('utm_campaign');
    expect(code).not.toContain('Failed </script>');
    expect(websiteCode({ ...form, utm: false })).not.toContain('utm_campaign');
  });

  it('keeps every question apart from the others and from what the form sends itself', () => {
    const others = [{ name: 'Email', attribute: 'email' }];
    expect([ownName(' Your   name ', others), ownName('Email', others), ownName('page_url', others), ownName('2', others)]).toEqual(['Your name', 'Email 2', 'page_url:', '2:']);
    expect(questionsOf(fieldMapOf(others))).toEqual(others);
    expect([questionsOf('not json'), questionsOf(null), fieldMapOf([])]).toEqual([[], [], null]);
  });
});
