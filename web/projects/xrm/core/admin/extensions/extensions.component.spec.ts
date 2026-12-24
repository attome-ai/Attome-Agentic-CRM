import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { ExtensionAdminService } from '../data/services/extension-admin.service';
import { ExtensionsComponent } from './extensions.component';

/** A live line the test speaks on. */
class Line {
  closed = false;
  private hear: (event: MessageEvent<string>) => void = () => undefined;
  addEventListener(_: string, listener: (event: MessageEvent<string>) => void): void { this.hear = listener; }
  close(): void { this.closed = true; }
  say(data: unknown): void { this.hear({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent<string>); }
}
const run = (id: string, part: object = {}) => ({
  id, version: 3, started_at: '2026-11-05T10:00:00Z', duration_ms: 5, fuel_used: 10, ok: true, is_test: false, logs: [], memory_peak_bytes: 0, error_at: null, ...part,
});
const version = (name: string, number: number, status: string) => ({ id: `${name}${number}`, name, version: number, status, module_sha256: 'a', manifest: {}, created_at: '2026-11-05T10:00:00Z' });

describe('ExtensionsComponent (AE2-T4)', () => {
  let lines: Line[];
  let svc: Record<'versions' | 'runs' | 'tail', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    lines = [];
    const runs = [
      run('r1', { ok: false, duration_ms: 1234, error: 'trap: <b>bad</b>\n  at decide', logs: [{ level: 'info', message: 'called ERP with key ***' }, { oops: true }], memory_peak_bytes: 2_000_000, error_at: { file: 'src/lib.rs', line: 12, column: 9 } }),
      run('r2', { is_test: true }),
    ];
    svc = {
      versions: vi.fn(() => of({ items: [version('erp_sync', 3, 'published'), version('erp_sync', 2, 'superseded'), version('welcome', 1, 'draft')], total: 3, page: 1, page_size: 3 })),
      runs: vi.fn(() => of({ items: runs, total: 2, page: 1, page_size: 2 })),
      tail: vi.fn(() => { const line = new Line(); lines.push(line); return line; }),
    };
    TestBed.configureTestingModule({ imports: [ExtensionsComponent], providers: [...pageProviders({}), { provide: ExtensionAdminService, useValue: svc }] });
  });

  async function render() {
    const fixture = TestBed.createComponent(ExtensionsComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const ids = () => [...root.querySelectorAll('[data-run]')].map(button => button.getAttribute('data-run'));
    return { fixture, root, press, settle, ids };
  }

  it('lists each extension once, as its newest version', async () => {
    const { root } = await render();
    expect([...root.querySelectorAll('[data-testid="extensions"] tbody tr')].map(row => [...row.querySelectorAll('td')].slice(0, 3).map(cell => cell.textContent?.trim())))
      .toEqual([['erp_sync', '3', 'Published'], ['welcome', '1', 'Draft']]);
  });

  it('shows how a run ended, where it stopped, and what it wrote as text', async () => {
    const { root, press } = await render();
    await press('[data-runs="erp_sync"]');
    expect(svc.runs).toHaveBeenCalledWith('erp_sync');
    expect([...root.querySelectorAll('[data-testid="extension-runs"] tbody tr')].map(row => [...row.querySelectorAll('td')].slice(1, 4).map(cell => cell.textContent?.trim())))
      .toEqual([['extensionsAdmin.failed', '1.2 secs', '2 MB'], ['extensionsAdmin.okTest', '5 ms', '—']]);
    await press('[data-run="r1"]');
    expect(root.querySelector('[data-testid="run-stopped"]')?.textContent).toBe('extensionsAdmin.stoppedAt src/lib.rs 12 9');
    expect(root.querySelector('[data-testid="run-error"]')?.textContent).toContain('<b>bad</b>');
    expect(root.querySelector('[data-testid="run-error"] b')).toBeNull();
    expect([...root.querySelectorAll('[data-testid="run-lines"] li')].map(line => line.textContent)).toEqual(['info called ERP with key ***']);
  });

  it('follows new runs, the newest first, and stops with another choice', async () => {
    const { root, press, settle, ids } = await render();
    await press('[data-runs="erp_sync"]');
    await press('[data-testid="follow"]');
    expect(svc.tail).toHaveBeenCalledWith('erp_sync');
    lines[0].say(run('r3'));
    lines[0].say(run('r3', { ok: false }));
    lines[0].say('not a run');
    lines[0].say('null');
    await settle();
    expect(ids()).toEqual(['r3', 'r1', 'r2']);
    await press('[data-runs="welcome"]');
    expect(lines[0].closed).toBe(true);
    expect(root.querySelector('[data-testid="follow"]')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('hangs up when the page is left', async () => {
    const { fixture, press } = await render();
    await press('[data-runs="erp_sync"]');
    await press('[data-testid="follow"]');
    fixture.destroy();
    expect(lines[0].closed).toBe(true);
  });
});
