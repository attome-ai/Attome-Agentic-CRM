import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { StageBarComponent, StageProcessView, missingFor } from './stage-bar.component';

const PROCESS: StageProcessView = {
  id: 'p-1', name: 'Pipeline', entity: 'opportunity',
  stages: [
    { code: 'qualify', label_en: 'Qualify', required: ['budget'], checklist: ['Call the buyer'], next: ['propose', 'lost'] },
    { code: 'propose', label_en: 'Propose', label_ar: 'عرض', required: ['amount', 'close_date'], next: ['won', 'lost'] },
    { code: 'won', label_en: 'Won' },
    { code: 'lost', label_en: 'Lost' },
  ],
};

describe('StageBarComponent (M7-T2)', () => {
  function create(values: Record<string, unknown>, failure?: { status: number }) {
    const get = vi.fn((_url: string) => failure ? throwError(() => failure) : of(PROCESS));
    TestBed.configureTestingModule({ imports: [StageBarComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(StageBarComponent);
    fixture.componentRef.setInput('entityName', 'opportunity');
    fixture.componentRef.setInput('values', values);
    fixture.componentRef.setInput('labelOf', (field: string) => field === 'close_date' ? 'Close date' : field);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, get, el, next: (code: string) => el.querySelector<HTMLButtonElement>(`[data-next="${code}"]`) };
  }

  it('shows the stages with the present one marked and those behind it ticked', () => {
    const { el, get } = create({ stage: 'propose', budget: 1000 });
    expect(get).toHaveBeenCalledWith('/api/v1/stage-processes/for/opportunity');
    expect(el.querySelector('[aria-current="step"]')?.getAttribute('data-stage')).toBe('propose');
    expect([...el.querySelectorAll('[data-stage]')].map(step => step.getAttribute('data-step'))).toEqual(['done', 'now', 'ahead', 'ahead']);
  });

  it('starts a record without a stage at the first one, with its checklist', () => {
    const { el } = create({});
    expect(el.querySelector('[aria-current="step"]')?.getAttribute('data-stage')).toBe('qualify');
    expect(el.textContent).toContain('Call the buyer');
  });

  it('names the fields a next stage still needs, and cannot be moved there', () => {
    const { el, next } = create({ stage: 'qualify', amount: 900 });
    expect(next('propose')!.disabled).toBe(true);
    expect(el.querySelector('[data-missing="propose"]')?.textContent).toContain('Close date');
    expect(next('lost')!.disabled).toBe(false);
    expect(next('won')).toBeNull();
  });

  it('says which stage was chosen', () => {
    const { fixture, next } = create({ stage: 'qualify', amount: 900, close_date: '2026-11-01' });
    const chosen: string[] = [];
    fixture.componentInstance.choose.subscribe(code => chosen.push(code));
    next('propose')!.click();
    expect(chosen).toEqual(['propose']);
  });

  it('draws nothing for an entity without a stage process, and says when it could not be read', () => {
    expect(create({}, { status: 404 }).el.querySelector('nav, [role="alert"]')).toBeNull();
    TestBed.resetTestingModule();
    expect(create({}, { status: 500 }).el.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('finds the empty required fields', () => {
    expect(missingFor(PROCESS.stages[1], { amount: 0, close_date: ' ' })).toEqual(['close_date']);
    expect(missingFor(PROCESS.stages[2], {})).toEqual([]);
  });
});
