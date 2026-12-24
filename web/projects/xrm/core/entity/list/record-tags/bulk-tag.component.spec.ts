import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { BulkTagComponent } from './bulk-tag.component';

describe('BulkTagComponent (B4-T4)', () => {
  function create() {
    const post = vi.fn((..._args: unknown[]) => of({ changed: 2, failed: [{ id: 'c', code: 'forbidden' }] }) as unknown);
    const get = vi.fn((..._args: unknown[]) => of({ items: [{ id: 't1', name: 'VIP', colour: null, personal: false, uses: 4 }] }));
    TestBed.configureTestingModule({ imports: [BulkTagComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(BulkTagComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordIds', ['a', 'b', 'c']);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLElement>('[data-testid="bulk-tag"]')?.click();
    fixture.detectChanges();
    return { fixture, tag: fixture.componentInstance, el, post, get };
  }

  it('puts a tag on every chosen record and says how many took it', () => {
    const { tag, post } = create();
    const changed = vi.fn();
    tag.changed.subscribe(changed);
    tag.add('  VIP ');
    expect(post).toHaveBeenCalledWith('/api/v1/account/tags/bulk', { ids: ['a', 'b', 'c'], add: { name: 'VIP' } });
    expect(tag.said()).toBe('recordTags.bulkResult 1 2 1');
    expect(changed).toHaveBeenCalledOnce();
  });

  it('takes a known tag off', () => {
    const { fixture, tag, el, post, get } = create();
    tag.suggest('vi');
    expect(get).toHaveBeenCalledWith('/api/v1/tags/suggest', { q: 'vi' });
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('[data-remove="t1"]')!.click();
    expect(post).toHaveBeenCalledWith('/api/v1/account/tags/bulk', { ids: ['a', 'b', 'c'], remove_tag_id: 't1' });
  });

  it('sends nothing for an empty name, and says why it failed', () => {
    const { tag, post } = create();
    tag.add('   ');
    expect(post).not.toHaveBeenCalled();
    post.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden' })));
    tag.add('VIP');
    expect(tag.error()).toBe('words for the error');
    expect(tag.busy()).toBe(false);
  });
});
