import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, provideAttomeI18n } from '@attome/base';
import { describe, expect, it, vi } from 'vitest';

import { SecretOnceComponent } from './secret-once.component';

function open(inputs: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ providers: [provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }] });
  const fixture = TestBed.createComponent(SecretOnceComponent);
  const all = { heading: 'The new key', parts: [{ name: 'Key', value: 'abc-123' }, { name: 'Number', value: '7', note: 'Not a secret.' }], ...inputs };
  for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value);
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  return { page: fixture.nativeElement as HTMLElement, closed };
}

describe('base-secret-once', () => {
  it('shows every part with a button that copies it, and says that this is the only time', () => {
    const { page } = open();
    expect([...page.querySelectorAll('[data-secret]')].map(one => one.textContent)).toEqual(['abc-123', '7']);
    expect(page.querySelectorAll('base-copy button')).toHaveLength(2);
    expect(page.querySelector('dd.hint')?.textContent).toBe('Not a secret.');
    expect(page.textContent).toContain('only');
  });

  it('says what to do with it where the page knows', () => {
    const { page } = open({ lead: 'Give it to the scanner.' });
    expect(page.textContent).toContain('Give it to the scanner.');
    expect(page.textContent).not.toContain('only');
  });

  it('closes when it is kept, and with Escape', () => {
    const { page, closed } = open();
    page.querySelector<HTMLButtonElement>('[data-stored]')?.click();
    expect(closed).toHaveBeenCalledTimes(1);
    page.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(closed).toHaveBeenCalledTimes(2);
  });
});
