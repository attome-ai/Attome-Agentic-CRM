import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { afterEach, describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { DeclarativeWidgetRendererComponent } from './declarative-widget-renderer.component';
import type { DeclarativeWidgetColumn } from './declarative-widget.types';

const hacked = globalThis as unknown as { __hacked?: boolean };

function render(columns: DeclarativeWidgetColumn[], rows: Record<string, unknown>[], language = 'en') {
  TestBed.configureTestingModule({ imports: [DeclarativeWidgetRendererComponent], providers: pageProviders({}) });
  (TestBed.inject(LangService).current as unknown as { set(language: string): void }).set(language);
  const fixture = TestBed.createComponent(DeclarativeWidgetRendererComponent);
  fixture.componentRef.setInput('config', { query_ref: 'q1', columns });
  fixture.componentRef.setInput('rows', rows);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

/**
 * Names, links, colours and values of such a table are written by people. A
 * payload in any of them stays the text it is: it makes no element, no
 * attribute that runs something, and it does arrive (or the test would prove
 * nothing).
 */
function staysText(host: HTMLElement, payload: string): void {
  expect(host.querySelectorAll('script, img, svg, iframe')).toHaveLength(0);
  expect([...host.querySelectorAll('*')].flatMap(node => [...node.attributes]).filter(attribute => attribute.name.startsWith('on'))).toEqual([]);
  expect(host.textContent).toContain(payload);
  expect(hacked.__hacked).toBeUndefined();
}

// negative: nothing anybody writes into its settings or its rows runs.
describe('a declared table keeps what people write as text', () => {
  afterEach(() => { delete hacked.__hacked; });

  it('in the name of a column, in both languages', () => {
    const payload = '<img src=x onerror="__hacked = true">';
    staysText(render([{ field: 'name', label: payload }], [{ name: 'Acme' }]), payload);
    TestBed.resetTestingModule();
    const arabic = '<script>__hacked = true</script>';
    staysText(render([{ field: 'name', label: 'Name', label_ar: arabic }], [{ name: 'Acme' }], 'ar'), arabic);
  });

  it('in a value, also when it is shown as a badge', () => {
    const payload = '<svg onload="__hacked = true">';
    staysText(render([{ field: 'note', label: 'Note' }], [{ note: payload }]), payload);
    TestBed.resetTestingModule();
    const badge = '"><script>__hacked = true</script>';
    const host = render([{ field: 'status', label: 'Status', format: { kind: 'badge' } }], [{ status: badge }]);
    staysText(host, badge);
    expect(host.querySelector('.badge')?.textContent).toContain(badge);
  });

  it.each(['javascript:__hacked = true', 'data:text/html,<script>alert(1)</script>', '//evil.example/x'])('in a link to %s, which is no link then', target => {
    const host = render([{ field: 'name', label: 'Name', link: { kind: 'external', target } }], [{ name: 'Acme' }]);

    staysText(host, 'Acme');
    expect(host.querySelector('a')).toBeNull();
  });

  it('in a link it is put into', () => {
    const payload = '"><script>__hacked = true</script>';
    const host = render([{ field: 'name', label: 'Name', link: { kind: 'external', target: 'https://example.com/{name}' } }], [{ name: payload }]);

    staysText(host, payload);
    expect(host.querySelector('a')?.getAttribute('href')).toBe(`https://example.com/${payload}`);
    expect(host.querySelector('a')?.getAttribute('rel')).toContain('noopener');
  });

  it('in a colour, which is none then', () => {
    const color = 'red; background:url(javascript:__hacked=true)';
    const host = render([{ field: 'amount', label: 'Amount', conditional_colors: [{ when: { field: 'amount', operator: 'gt', value: 0 }, color }] }], [{ amount: 100 }]);

    staysText(host, '100');
    expect(host.querySelector('td')?.innerHTML).not.toContain('javascript:');
    expect(host.querySelector('.marked')).toBeNull();
  });
});

describe('a declared table', () => {
  const plain = (node: Element | null) => node?.textContent?.trim().replace(/\u00a0/g, ' ');

  // regression: amounts stood there as $1,234.50, whatever the reader's own settings.
  it('writes amounts, numbers and days the way the product does', () => {
    const host = render([
      { field: 'amount', label: 'Amount', format: { kind: 'currency', currency_code: 'SAR' } },
      { field: 'share', label: 'Share', format: { kind: 'number', decimals: 1 } },
      { field: 'due', label: 'Due', format: { kind: 'date' } },
    ], [{ amount: 1234.5, share: 3, due: '2026-04-05' }]);

    expect([...host.querySelectorAll('td')].map(plain)).toEqual(['SAR 1,234.50', '3.0', '5 Apr 2026']);
    expect([...host.querySelectorAll('td')].map(td => td.classList.contains('num'))).toEqual([true, true, false]);
  });

  // regression: a light colour made the value itself unreadable.
  it('marks a value with a colour beside it, and leaves the text as it is', () => {
    const host = render([{ field: 'amount', label: 'Amount', conditional_colors: [{ when: { field: 'amount', operator: 'gt', value: 0 }, color: '#22c55e' }] }], [{ amount: 100 }, { amount: -5 }]);

    const [good, bad] = [...host.querySelectorAll<HTMLElement>('.dw-cell')];
    expect(good.style.getPropertyValue('--mark')).toBe('#22c55e');
    expect(good.style.color).toBe('');
    expect(good.querySelector('.mark')).not.toBeNull();
    expect(bad.querySelector('.mark')).toBeNull();
  });

  // negative: no button promises something nobody carries out.
  it('shows a value that names an action as text', () => {
    const host = render([{ field: 'name', label: 'Name', link: { kind: 'action', action_id: 'record.get' } }], [{ name: 'Acme', id: 'r-1' }]);

    expect(host.querySelector('button, a')).toBeNull();
    expect(plain(host.querySelector('td'))).toBe('Acme');
  });

  it('says when there is nothing to show', () => {
    expect(render([{ field: 'name', label: 'Name' }], []).textContent).toContain('dashboard.viewer.noRowsReturned');
  });
});
