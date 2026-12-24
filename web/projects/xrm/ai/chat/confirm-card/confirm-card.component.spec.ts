import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { ChatService } from '../services/chat.service';
import type { ToolCallView } from '../services/chat.service';
import { ConfirmCardComponent } from './confirm-card.component';
import type { ConfirmCardResult } from './confirm-card.component';

const CONV = 'conv-1';
const CALL: ToolCallView = {
  tool_call_id: 'call-1',
  turn_id: 't1',
  action_id: 'record.update',
  status: 'proposed',
  arguments: { entity: 'support_case', record_id: 'r1', values: { status: 'on_hold' }, row_version: 4 },
  arguments_hash: 'hash-abc',
  approval_request_id: null,
  created_at: '2026-09-22T00:00:00Z',
  resolved_at: null,
};
const FIELDS: FieldSchema[] = [
  { ...testChoice('status', ['open', 'on_hold']), display_name: 'Status now' }, testField('refund', 'currency'), testField('reply', 'rich_text'),
];

describe('ConfirmCardComponent', () => {
  let confirm: ReturnType<typeof vi.fn>;
  let currentRecord: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    confirm = vi.fn().mockReturnValue(of({ outcome: 'executed', result: {} }));
    currentRecord = vi.fn().mockReturnValue(of({ status: 'open' }));
    TestBed.configureTestingModule({
      imports: [ConfirmCardComponent],
      providers: [
        ...pageProviders({}),
        { provide: ChatService, useValue: { confirm, currentRecord, reject: vi.fn().mockReturnValue(of(undefined)) } },
        { provide: EntityService, useValue: { getSchema: () => of({ fields: FIELDS }) } },
      ],
    });
  });

  function create(part: Partial<ToolCallView> = {}) {
    const fixture = TestBed.createComponent(ConfirmCardComponent);
    fixture.componentRef.setInput('conversationId', CONV);
    fixture.componentRef.setInput('toolCall', { ...CALL, ...part });
    const results: ConfirmCardResult[] = [];
    fixture.componentInstance.resolved.subscribe((r) => results.push(r));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { el, results, texts: (cells: string) => [...el.querySelectorAll(cells)].map((cell) => cell.textContent?.trim()) };
  }

  it('shows the concrete diff in words: current beside proposed', () => {
    const { texts } = create();
    expect(currentRecord).toHaveBeenCalledWith('support_case', 'r1');
    expect(texts('tbody th')).toEqual(['Status now']);
    expect(texts('tbody td')).toEqual(['Open', 'On hold']);
  });

  it('writes amounts and groups of values readably', () => {
    const { texts } = create({ action_id: 'record.create', arguments: { entity: 'support_case', values: { currency: 'SAR', meta: { due_day: 'Friday' }, refund: 1200 } } });
    expect(texts('tbody td').map((text) => text?.replace(/\s/g, ' '))).toEqual(['SAR', 'Due day: Friday', 'SAR 1,200']);
  });

  /** What a person confirms is never shortened: a long text or a link's address would hide what is sent. */
  it('shows a proposed text in full', () => {
    const reply = `<p>${'x'.repeat(300)} <a href="https://pay.example">here</a></p>`;
    expect(create({ action_id: 'record.create', arguments: { entity: 'support_case', values: { reply } } }).texts('tbody td')).toEqual([reply]);
  });

  /** I-13 / A-08: confirming sends the hash; the displayed arguments never go back. */
  it('confirms with the stored hash and nothing else', () => {
    const { el, results } = create();
    el.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]).toEqual([CONV, 'call-1', 'hash-abc']);
    expect(results).toEqual([{ kind: 'executed' }]);
  });

  it('reports an approval request instead of an execution', () => {
    confirm.mockReturnValue(of({ outcome: 'approval_requested', approval_request_id: 'appr-1' }));
    const { el, results } = create();
    el.querySelector<HTMLButtonElement>('.btn-primary')!.click();
    expect(results).toEqual([{ kind: 'approval_requested', approvalRequestId: 'appr-1' }]);
  });

  it('still works without a diff when the record cannot be read', () => {
    currentRecord.mockReturnValue(throwError(() => ({ status: 404, kind: 'not_found', message: 'x' })));
    const { el, texts } = create();
    expect(el.textContent).toContain('aiChat.confirm.currentUnavailable');
    expect(texts('tbody td')).toEqual(['On hold']);
  });

  /** Regression (C7 browser pass, RTL): record values keep their own direction. */
  it('lets diff values take their own direction', () => {
    const cells = [...create().el.querySelectorAll('tbody td')];
    expect(cells.length).toBeGreaterThan(0);
    for (const td of cells) expect(td.getAttribute('dir')).toBe('auto');
  });
});
