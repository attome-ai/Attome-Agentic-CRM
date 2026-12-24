import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, provideAttomeI18n } from '@attome/base';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CopyComponent } from './copy.component';

describe('base-copy', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('copies its text and says so until the text changes', async () => {
    const writeText = vi.fn((_: string) => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    TestBed.configureTestingModule({ imports: [CopyComponent], providers: [provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }] });
    const fixture = TestBed.createComponent(CopyComponent);
    fixture.componentRef.setInput('text', '/srv/backups');
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    page.querySelector('button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith('/srv/backups');
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Copied');
    fixture.componentRef.setInput('text', '/srv/other');
    fixture.detectChanges();
    expect(page.querySelector('[role="status"]')?.textContent).toBe('');
  });
});
