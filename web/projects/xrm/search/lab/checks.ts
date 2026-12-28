/** One ready-made search that shows whether one part of the search works. Its words are in the catalogue, by `key`. */
export interface Check {
  key: string;
  query: string;
  audience: 'human' | 'agent';
  /** The refusal it should end in; every other check should be answered. */
  refused?: number;
}

const check = (key: string, query: string, audience: Check['audience'] = 'human', refused?: number): Check => ({ key, query, audience, refused });

export const CHECKS: readonly Check[] = [
  check('number', 'INV-9001'),
  check('start', 'ACME Tra'),
  check('words', 'wholesale electronics distributor'),
  check('some', 'which customer uses Zebra scanners'),
  check('mistake', 'Zenth Logistcs'),
  check('taa', 'شركه'),
  check('alef', 'احمد'),
  check('digits', '٩٠٠١'),
  check('mixed', 'فاتورة ACME'),
  check('phrase', '"ACME Trading LLC"'),
  check('broad', 'a'),
  check('nothing', 'zzzzqqqxyzzy'),
  check('long', Array.from({ length: 40 }, (_, at) => `term${at}`).join(' '), 'human', 422),
  check('count', 'how many invoices are open', 'agent'),
  check('countAr', 'كم عدد الفواتير المفتوحة', 'agent'),
  check('agent', 'invoice', 'agent'),
];
