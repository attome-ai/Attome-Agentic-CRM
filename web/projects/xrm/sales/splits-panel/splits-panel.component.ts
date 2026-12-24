import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin, map } from 'rxjs';
import { SalesApiService } from '../sales-api.service';
import { SalesTeamApiService, type SplitRow, type SplitType, type TeamMember } from '../team-api';

/** The feature that turns splits on. */
export const SPLITS_FLAG = 'sales.splits';

function num(text: string | null | undefined): number {
  const n = Number.parseFloat((text ?? '').trim());
  return Number.isFinite(n) ? n : 0;
}

/** Each split type's total percent over `rows` (whole-deal and per-line splits apart). Pure. */
export function typeTotals(rows: readonly SplitRow[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.split_type_ref}|${r.line_ref ?? ''}`;
    totals.set(key, (totals.get(key) ?? 0) + num(r.percent));
  }
  return totals;
}

/**
 * The split types that must total 100 (revenue types) but do not, for the
 * whole deal or one line. A type with no splits is not checked. Pure.
 */
export function unbalancedTypes(rows: readonly SplitRow[], types: readonly SplitType[]): string[] {
  const must = new Set(types.filter(t => t.must_total_100).map(t => t.id));
  const out = new Set<string>();
  for (const [key, total] of typeTotals(rows)) {
    const type = key.split('|')[0];
    if (must.has(type) && Math.abs(total - 100) > 0.005) out.add(type);
  }
  return [...out];
}

/**
 * D7-T7: who gets which share of the credit for an opportunity, as its Splits
 * tab. Each split credits somebody on the team with a percentage of one type,
 * for the whole deal or one line; the totals follow what is typed, and a type
 * that must total 100 is not saved with less or more. A won deal's change
 * needs a reason and waits for an approval. Amounts show only when the server
 * sends them (field security can hide `amount`).
 */
@Component({
  selector: 'xrm-sales-splits-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, TranslatePipe],
  host: { class: 'page-stack' },
  templateUrl: './splits-panel.component.html',
  styles: '.share { inline-size: 6rem; text-align: end; }',
})
export class SplitsPanelComponent {
  private readonly sales = inject(SalesApiService);
  private readonly team = inject(SalesTeamApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly rights = inject(AccessService);
  protected readonly format = inject(LocalFormat);

  readonly entityName = input('opportunity');
  readonly recordId = input<string | null>(null);

  private readonly turn = signal(0);
  protected readonly on = answerTo(() => (this.recordId() ? { turn: this.turn() } : null), () => this.sales.featureOn(SPLITS_FLAG));
  protected readonly found = answerTo(
    () => { const id = this.recordId(); return id && this.on.value() ? { id, turn: this.turn() } : null; },
    ({ id }) => forkJoin({ rows: this.team.splits(id), types: this.team.splitTypes(), members: this.team.members(id), deal: this.sales.opportunity(id) }),
  );
  protected readonly types = computed(() => this.found.value()?.types ?? []);
  protected readonly members = computed(() => this.found.value()?.members ?? []);
  protected readonly won = computed(() => this.found.value()?.deal.data['stage'] === 'closed_won');
  protected readonly currency = computed(() => { const code = this.found.value()?.deal.data['currency']; return typeof code === 'string' ? code : null; });

  /** The splits as they stand on the screen. */
  protected readonly rows = linkedSignal<readonly SplitRow[]>(() => this.found.value()?.rows ?? []);
  protected readonly changed = computed(() => JSON.stringify(this.rows()) !== JSON.stringify(this.found.value()?.rows ?? []));
  protected readonly reason = signal('');
  protected readonly work = pageWork();

  private readonly settled = toSignal(this.rights.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayChange = computed(() => this.settled() && this.rights.hasPrivilege('opportunity.update'));

  /** Whether the server sent amounts (field security may omit them). */
  protected readonly showAmount = computed(() => this.rows().some(r => r.amount !== undefined));
  private readonly unbalanced = computed(() => unbalancedTypes(this.rows(), this.types()));
  protected readonly totals = computed(() => {
    const totals = typeTotals(this.rows().filter(r => r.line_ref === null));
    return this.types()
      .filter(t => totals.has(`${t.id}|`))
      .map(t => ({ type: t, total: totals.get(`${t.id}|`) ?? 0, off: this.unbalanced().includes(t.id) }));
  });

  constructor() { inject(UnsavedWork).watch(() => this.changed()); }

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected nameOf(member: TeamMember): string {
    return (member.user_ref ? this.names.record(PERSON, member.user_ref) : this.names.record('contact', member.partner_contact_ref ?? '')) || '';
  }
  protected memberName(id: string): string { const member = this.members().find(one => one.id === id); return member ? this.nameOf(member) : '—'; }
  protected typeName(id: string): string { return this.types().find(one => one.id === id)?.name ?? '—'; }
  protected percent(value: string): string { return this.format.percent(num(value) / 100, 2); }

  protected addRow(): void {
    const [member, type] = [this.members().at(0), this.types().at(0)];
    if (!member || !type) { this.work.failed.set(this.say('noTypes')); return; }
    this.rows.update(rows => [...rows, { member_ref: member.id, split_type_ref: type.id, line_ref: null, percent: '' }]);
  }
  protected removeRow(at: number): void { this.rows.update(rows => rows.filter((_, i) => i !== at)); }
  protected setRow(at: number, patch: Partial<SplitRow>): void { this.rows.update(rows => rows.map((row, i) => (i === at ? { ...row, ...patch } : row))); }
  protected undo(): void { this.rows.set(this.found.value()?.rows ?? []); this.reason.set(''); this.work.clear(); }

  protected async save(): Promise<void> {
    const [id, reason] = [this.recordId(), this.reason().trim()];
    if (!id) return;
    this.work.clear();
    const off = this.types().filter(type => this.unbalanced().includes(type.id)).map(type => type.name);
    if (off.length) { this.work.failed.set(this.say('notBalanced', { types: this.format.list(off) })); return; }
    if (this.won() && !reason) { this.work.failed.set(this.say('reasonNeeded')); return; }
    const saved = await this.work.run(this.team.saveSplits(id, [...this.rows()], this.won() ? reason : null), out => this.say(out.approval_request_id ? 'pendingApproval' : 'saved'));
    if (!saved) return;
    // Until somebody approves a won deal's change, the splits stay as they were.
    if (saved.answer.approval_request_id) this.rows.set(this.found.value()?.rows ?? []);
    this.reason.set('');
    this.again();
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.sales.splits.${key}`, values); }
}
