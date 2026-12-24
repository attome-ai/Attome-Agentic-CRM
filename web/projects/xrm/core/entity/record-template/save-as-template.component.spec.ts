import { TestBed } from '@angular/core/testing';
import type { Outcome } from '@attome/xrm/core/entity/kit';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { SaveAsTemplateComponent, templateName } from './save-as-template.component';

describe('SaveAsTemplateComponent (B8-T3)', () => {
  let post: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    post = vi.fn(() => of({ id: 't1', name: 'new_store', values: 4 }));
    TestBed.configureTestingModule({ imports: [SaveAsTemplateComponent], providers: pageProviders({ post }) });
  });

  function render() {
    const fixture = TestBed.createComponent(SaveAsTemplateComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordId', 'r1');
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    const closed: (Outcome | null)[] = [];
    fixture.componentInstance.closed.subscribe(outcome => closed.push(outcome));
    return { fixture, page: fixture.componentInstance, closed };
  }

  it('keeps a template under a name made from its label', () => {
    expect(templateName('  New store (Riyadh) ')).toBe('new_store_riyadh');
    expect(templateName('متجر جديد')).toBe('متجر_جديد');
    expect(templateName(' … ')).toBe('');
  });

  it('saves the record as a draft and says how much it holds', () => {
    const { page, closed } = render();
    page.save();
    expect(post).not.toHaveBeenCalled();
    page.labelEn.set(' New store ');
    page.save();
    expect(post).toHaveBeenCalledWith('/api/v1/record-templates/from-record', {
      entity: 'account', id: 'r1', name: 'new_store', label_en: 'New store',
    });
    expect(closed).toEqual([{ tone: 'good', text: 'recordTemplates.saved New store 4' }]);
  });

  it('stays open and says why when the server refuses', () => {
    post.mockReturnValue(throwError(() => ({ kind: 'conflict', message: 'x' })));
    const { fixture, page, closed } = render();
    page.labelEn.set('New store');
    page.save();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="sat-message"]')?.textContent).toContain('words for the error');
    expect(closed).toEqual([]);
  });
});
