import { describe, expect, it } from 'vitest';

import { appName, originName } from './app-name';

const WORDS: Record<string, string> = { 'moduleName.customer_service': 'Customer service', 'changesets.layer.customer': 'Customer' };
const lang = { translate: (key: string) => WORDS[key] ?? key };

describe('app names', () => {
  it('names an app as people call it, one without a word by its own, and the platform Attome', () => {
    expect([appName('customer-service', lang), appName('tax-pack', lang), appName('platform', lang), appName('', lang)]).toEqual(['Customer service', 'Tax pack', 'Attome', 'Attome']);
  });

  it('says whose change it is', () => {
    expect([originName('platform', 'platform', lang), originName('product', 'customer-service', lang), originName('customer', 'acme', lang)]).toEqual(['Attome', 'Customer service', 'Customer']);
  });
});
