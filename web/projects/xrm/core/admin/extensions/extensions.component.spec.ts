import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ExtensionAdminService } from '../data/services/extension-admin.service';
import { ExtensionsComponent } from './extensions.component';

/** A live tail the test drives. */
class FakeTail {
  private readonly listeners = new Map<string, (e: MessageEvent<string>) => void>();
  closed = false;
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void): void {
    this.listeners.set(type, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(type: string, data: unknown): void {
    this.listeners.get(type)?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
}

describe('ExtensionsComponent (AE2-T4)', () => {
  function setUp() {
    const tails: FakeTail[] = [];
    const versions = [
      { id: 'v3', name: 'erp_sync', version: 3, status: 'published', module_sha256: 'a', manifest: {}, created_at: '2026-11-05T10:00:00Z' },
      { id: 'v2', name: 'erp_sync', version: 2, status: 'superseded', module_sha256: 'b', manifest: {}, created_at: '2026-11-04T10:00:00Z' },
      { id: 'w1', name: 'welcome', version: 1, status: 'draft', module_sha256: 'c', manifest: {}, created_at: '2026-11-03T10:00:00Z' },
    ];
    const runs = [
      {
        id: 'r1', version: 3, started_at: '2026-11-05T10:01:00Z', duration_ms: 12, fuel_used: 1234,
        ok: false, error: 'trap: <b>bad</b>\n  at decide (src/lib.rs:12:9)', is_test: false,
        logs: [{ level: 'info', message: 'called ERP with key ***' }, { oops: true }],
        memory_peak_bytes: 2 * 1024 * 1024, error_at: { file: 'src/lib.rs', line: 12, column: 9 },
      },
      {
        id: 'r2', version: 3, started_at: '2026-11-05T10:00:00Z', duration_ms: 5, fuel_used: 10, ok: true,
        is_test: true, logs: [], memory_peak_bytes: 0, error_at: null,
      },
    ];
    const svc = {
      versions: vi.fn(() => of({ items: versions, total: 3, page: 1, page_size: 3 })),
      runs: vi.fn(() => of({ items: runs, total: 2, page: 1, page_size: 2 })),
      tail: vi.fn(() => {
        const tail = new FakeTail();
        tails.push(tail);
        return tail;
      }),
    };
    TestBed.configureTestingModule({
      imports: [ExtensionsComponent],
      providers: [
        { provide: ExtensionAdminService, useValue: svc },
        {
          provide: LangService,
          useValue: {
            translate: (k: string, p?: Record<string, unknown>) => (p ? k + ' ' + JSON.stringify(p) : k),
            current: signal('en'), intlLocale: signal('en-US'), errorText: () => 'error',
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ExtensionsComponent);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement, svc, tails };
  }

  it('lists each extension once, as its newest version', () => {
    const { root } = setUp();
    const rows = Array.from(root.querySelectorAll('[data-extension-row]'));
    expect(rows.map(r => r.getAttribute('data-extension-row'))).toEqual(['erp_sync', 'welcome']);
    expect(rows[0].textContent).toContain('published');
  });

  it('shows the chosen extension runs with their result, and a run logs as text', () => {
    const { fixture, root, svc } = setUp();
    (root.querySelector('[data-show-runs="erp_sync"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(svc.runs).toHaveBeenCalledWith('erp_sync');
    expect(root.querySelector('[data-run-row="r1"] [data-result]')?.getAttribute('data-result')).toBe('failed');
    expect(root.querySelector('[data-run-row="r2"] [data-result]')?.getAttribute('data-result')).toBe('ok');

    (root.querySelector('[data-open-run="r1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const logs = root.querySelectorAll('[data-run-logs] li');
    expect(logs.length).toBe(1);
    expect(logs[0].textContent).toContain('called ERP with key ***');
    const error = root.querySelector('[data-run-error]');
    expect(error?.textContent).toContain('<b>bad</b>');
    expect(error?.querySelector('b')).toBeNull();
  });

  it('shows each run memory and, for a failed run, where it stopped', () => {
    const { fixture, root } = setUp();
    (root.querySelector('[data-show-runs="erp_sync"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('[data-run-row="r1"] [data-memory]')?.textContent).toContain('2');
    expect(root.querySelector('[data-run-row="r2"] [data-memory]')?.textContent?.trim()).toBe('–');

    (root.querySelector('[data-open-run="r1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const at = root.querySelector('[data-error-at]')?.textContent ?? '';
    expect(at).toContain('extensionsAdmin.stoppedAt');
    expect(at).toContain('src/lib.rs');
    expect(at).toContain('"line":"12"');
  });

  it('follows the chosen extension live, newest run first, and stops', () => {
    const { fixture, root, svc, tails } = setUp();
    (root.querySelector('[data-show-runs="erp_sync"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (root.querySelector('[data-follow-live]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(svc.tail).toHaveBeenCalledWith('erp_sync');
    expect(root.querySelector('[data-live-state]')).not.toBeNull();

    tails[0].emit('run', {
      id: 'r3', version: 3, started_at: '2026-11-05T10:02:00Z', duration_ms: 4, fuel_used: 9, ok: true,
      is_test: false, logs: [], memory_peak_bytes: 65536, error_at: null,
    });
    tails[0].emit('run', 'not a run');
    fixture.detectChanges();
    const rows = Array.from(root.querySelectorAll('[data-run-row]')).map(r => r.getAttribute('data-run-row'));
    expect(rows).toEqual(['r3', 'r1', 'r2']);

    (root.querySelector('[data-follow-live]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(tails[0].closed).toBe(true);
    expect(root.querySelector('[data-live-state]')).toBeNull();
  });

  it('stops following when another extension is chosen', () => {
    const { fixture, root, tails } = setUp();
    (root.querySelector('[data-show-runs="erp_sync"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (root.querySelector('[data-follow-live]') as HTMLButtonElement).click();
    (root.querySelector('[data-show-runs="welcome"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(tails[0].closed).toBe(true);
    expect(root.querySelector('[data-follow-live]')?.getAttribute('aria-pressed')).toBe('false');
  });
});
