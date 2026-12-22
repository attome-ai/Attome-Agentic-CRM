import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecoveryCodesComponent } from './recovery-codes.component';

describe('RecoveryCodesComponent', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows every code and copies them one per line', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    TestBed.configureTestingModule({
      imports: [RecoveryCodesComponent],
      providers: [{ provide: LangService, useValue: { translate: (key: string) => key } }],
    });
    const fixture = TestBed.createComponent(RecoveryCodesComponent);
    fixture.componentRef.setInput('codes', ['AAAA-1111', 'BBBB-2222']);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('li')].map(li => li.textContent)).toEqual(['AAAA-1111', 'BBBB-2222']);

    el.querySelector<HTMLButtonElement>('[data-testid="recovery-copy"]')!.click();
    expect(writeText).toHaveBeenCalledWith('AAAA-1111\nBBBB-2222');
    await Promise.resolve();
    expect(fixture.componentInstance.copied()).toBe(true);
  });
});
