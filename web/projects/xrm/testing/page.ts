import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { vi } from 'vitest';

/**
 * Draws a page, and gives a test what somebody in front of it has: reading,
 * pressing, typing, choosing in a picker. Where the page goes is only noted
 * (`navigate`, `goTo`). The providers are set up before.
 */
export async function openInTest<T>(type: Type<T>, inputs: Record<string, unknown> = {}) {
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  const goTo = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(type);
  const page: HTMLElement = fixture.nativeElement;
  document.body.append(page);
  const settle = async (): Promise<void> => { for (let round = 0; round < 3; round++) { await fixture.whenStable(); fixture.detectChanges(); } };
  const give = async (all: Record<string, unknown>): Promise<void> => { for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value); await settle(); };
  await give(inputs);
  const find = <E extends HTMLElement = HTMLElement>(selector: string): E => {
    const found = page.querySelector<E>(selector);
    if (!found) throw new Error(`nothing on the page is ${selector}`);
    return found;
  };
  return {
    fixture, page, navigate, goTo, settle, give, find,
    has: (selector: string): boolean => !!page.querySelector(selector),
    text: (selector: string): string => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    /** The rows of the table with this test id. */
    rows: (table: string): string[] => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim()),
    /** Presses, and waits for what comes of it, a question answered on the way included. */
    press: async (selector: string): Promise<void> => { find(selector).click(); await settle(); await settle(); },
    type: async (selector: string, value: string, event = 'input'): Promise<void> => { const field = find<HTMLInputElement>(selector); field.value = value; field.dispatchEvent(new Event(event)); await settle(); },
    submit: async (selector: string): Promise<void> => { find(selector).dispatchEvent(new Event('submit', { cancelable: true })); await settle(); await settle(); },
    /** The first component of this kind, on the page or inside of `inside`: a picker to choose in, a part to hear from. */
    part: <P>(kind: Type<P>, inside?: string): P => (inside ? fixture.debugElement.query(By.css(inside)) : fixture.debugElement).query(By.directive(kind)).componentInstance as P,
    /** Chooses in the search field with this test id, or the one a selector finds. */
    choose: async (field: string, value: string): Promise<void> => {
      find(/^[\w-]+$/.test(field) ? `[data-testid="${field}"]` : field).click();
      await settle();
      const option = document.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`);
      if (!option) throw new Error(`${field} does not offer ${value}`);
      option.click();
      await settle();
    },
  };
}
