import { asciiDigits } from '@attome/base';

/** A quick-order line: a product code and how many, 1 when left out. */
export interface QuickLine {
  sku: string;
  quantity: number;
}

/** Quick-order text, one `SKU quantity` per line (spaces, tabs or a comma
 * between), blank lines skipped and a repeated product added up; `bad` names
 * the first line that is neither. Pure. */
export function parseQuickOrder(text: string): { lines: QuickLine[]; bad: string | null } {
  const lines = new Map<string, QuickLine>();
  for (const raw of text.split('\n')) {
    const row = raw.trim();
    if (!row) continue;
    const [sku, wanted, ...more] = row.split(/[\s,\u060c]+/).filter(Boolean);
    const quantity = wanted === undefined ? 1 : Number(asciiDigits(wanted));
    if (!sku || more.length || !Number.isInteger(quantity) || quantity <= 0) return { lines: [], bad: row };
    const known = lines.get(sku.toLowerCase());
    lines.set(sku.toLowerCase(), { sku: known?.sku ?? sku, quantity: quantity + (known?.quantity ?? 0) });
  }
  return { lines: [...lines.values()], bad: null };
}
