import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LangService } from '@attome/base';
import { describe, expect, it } from 'vitest';
import { OPERATIONS, auditAction } from './audit-words';

const reader = (code: string) => ({ current: () => code }) as unknown as LangService;
const en = reader('en');
const ar = reader('ar');

/** Every Rust source of the server, without its tests. */
function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'target') sources(join(dir, entry.name), found); }
    else if (entry.name.endsWith('.rs')) found.push(join(dir, entry.name));
  }
  return found;
}

const crates = resolve(process.cwd(), '../crates');

describe('auditAction', () => {
  it('says an event in the reader’s language', () => {
    expect(auditAction('approval_policy.create', 0, en)).toBe('Approval policy created');
    expect(auditAction('approval_policy.create', 0, ar)).toBe('إنشاء سياسة موافقة');
    expect(auditAction('portal login failed', 11, en)).toBe('Portal: sign-in failed');
  });

  it('knows the events that carry a value in their name', () => {
    expect(auditAction('login google refused: account_disabled', 11, en)).toBe('Sign-in refused');
    expect(auditAction('login google refused: session limit', 11, en)).toBe('Sign-in refused: too many sessions');
    expect(auditAction('portal grant on contact (public, read-only) removed', 29, en)).toBe('Portal: access to a record type taken away');
    expect(auditAction('s2s_permission:contact', 1, en)).toBe('What an integration client may do changed');
  });

  it('goes by the operation, then by the event itself', () => {
    expect(auditAction(null, 28, en)).toBe('Access given');
    expect(auditAction('something_new', 2, ar)).toBe('حذف');
    expect(auditAction('something_new', null, en)).toBe('Something new');
  });

  it('has words for every operation the server stores', () => {
    const model = readFileSync(join(crates, 'engine/attome-audit/src/model.rs'), 'utf-8');
    const codes = [...model.matchAll(/^ {4}(\w+) = (\d+),/gm)].map(m => [m[1].replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase(), Number(m[2])] as const);
    const operations = codes.slice(codes.findIndex(([name]) => name === 'create'));
    for (const [name, code] of operations.slice(0, OPERATIONS.length)) expect(OPERATIONS[code], `code ${code}`).toBe(name);
    for (const code of OPERATIONS.keys()) expect(auditAction(null, code, ar), OPERATIONS[code]).toMatch(/[؀-ۿ]/);
  });

  it('has words for every event the server names', () => {
    const events = new Set(sources(crates).flatMap(file => {
      const text = readFileSync(file, 'utf-8');
      return [
        ...text.matchAll(/(?:\.named\(\s*|event_name:\s*Some\(\s*)"([^"{]+)"/g),
        // Named by a helper of the file it stands in.
        ...text.matchAll(/\b(?:event|config_event|theme_event|rollout_event|audit_relationship_change)\((?!")[^;]*?"([a-z_]+(?:\.[a-z_]+)+)"/g),
      ].map(m => m[1]);
    }));
    expect(events.size).toBeGreaterThan(300);
    // Without words of its own an event is shown as it is written.
    expect([...events].filter(event => !/[؀-ۿ]/.test(auditAction(event, null, ar)))).toEqual([]);
    // It reads every source file of the server.
  }, 60_000);
});
