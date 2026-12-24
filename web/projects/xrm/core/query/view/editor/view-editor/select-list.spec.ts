import { describe, expect, it } from 'vitest';
import { withField } from './select-list';

describe('withField', () => {
  it('adds a column to a plain SELECT', () => {
    expect(withField('SELECT id, name FROM account WHERE is_active IS NOT FALSE', 'account', 'city'))
      .toBe('SELECT id, name, "city" FROM account WHERE is_active IS NOT FALSE');
  });

  it('says whose column it is when the table has another name, or stands beside others', () => {
    expect(withField('select a.id from account a where a.city = \'from here\'', 'account', 'city'))
      .toBe('select a.id, a."city" from account a where a.city = \'from here\'');
    expect(withField('SELECT account.id FROM account LEFT JOIN contact c ON c.id = account.contact_ref', 'account', 'city'))
      .toBe('SELECT account.id, account."city" FROM account LEFT JOIN contact c ON c.id = account.contact_ref');
    expect(withField('SELECT t.id FROM "order" AS t', 'order', 'total')).toBe('SELECT t.id, t."total" FROM "order" AS t');
  });

  it('is not misled by a FROM inside brackets', () => {
    expect(withField('SELECT id, (SELECT count(*) FROM contact) AS people FROM account', 'account', 'city'))
      .toBe('SELECT id, (SELECT count(*) FROM contact) AS people, "city" FROM account');
  });

  it('leaves alone what is more than a list of records', () => {
    for (const sql of [
      'SELECT city, count(*) FROM account GROUP BY city', 'SELECT id FROM account UNION SELECT id FROM contact',
      'WITH a AS (SELECT 1) SELECT id FROM account', 'SELECT DISTINCT city FROM account', 'SELECT id FROM contact', '',
    ]) expect(withField(sql, 'account', 'city')).toBeNull();
  });
});
