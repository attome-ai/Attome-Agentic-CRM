import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { ApiError, LangService, type Page, SdkService, TranslatePipe } from '@attome/base';

/** `autonomy::AutonomyLevel`, lowest first. */
export const AUTONOMY_LEVELS = ['suggest', 'ask_first', 'act_on_review', 'act_with_undo', 'act_and_report', 'automatic'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** `autonomy::AutonomyRow`. */
export interface AutonomyRow {
  id:                 string;
  level:              number;
  undo_seconds:       number;
  daily_limit:        number | null;
  money_cap_minor:    number | null;
  currency:           string | null;
  owned_records_only: boolean;
  hours_start:        number | null;
  hours_end:          number | null;
  time_zone:          string | null;
  row_version:        number;
}

/** `autonomy::AutonomyEntry`. */
export interface AutonomyEntry {
  action_id:     string;
  risk:          'Read' | 'Reversible' | 'Consequential';
  effect:        string;
  default_level: AutonomyLevel;
  level:         AutonomyLevel | null;
  locked:        boolean;
  row:           AutonomyRow | null;
}

/** `autonomy::AutonomyProposal` (AH8-T9). */
export interface AutonomyProposal {
  id:         string;
  action_id:  string;
  from_level: number | null;
  to_level:   number;
  agreement:  number;
  cases:      number;
  expires_at: string;
}

/** Stored level codes (`AutonomyLevel::as_i16`) to level names. */
export const LEVEL_BY_CODE: Record<number, AutonomyLevel> = {
  0: 'suggest', 1: 'ask_first', 2: 'act_with_undo', 3: 'act_and_report', 4: 'automatic', 5: 'act_on_review',
};

/** Whether saving `level` lets a consequential action run without approval. */
export function raisesConsequential(entry: AutonomyEntry, level: AutonomyLevel): boolean {
  return entry.risk === 'Consequential' && AUTONOMY_LEVELS.indexOf(level) > AUTONOMY_LEVELS.indexOf('ask_first');
}

/**
 * An agent's autonomy levels (roadmap AH8, V2-D693): for each action the
 * agent may call, how much it may do on its own, with the undo window and
 * the daily limit. No level set keeps the built-in rule. Administrators
 * only (the API refuses others). Logical CSS only.
 */
@Component({
  selector:        'xrm-ai-agent-autonomy',
  standalone:      true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:         [TranslatePipe],
  templateUrl:     './agent-autonomy.component.html',
  styleUrls:       ['./autonomy.component.css'],
})
export class AiAgentAutonomyComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  readonly agentId = input.required<string>();
  readonly levels  = AUTONOMY_LEVELS;
  readonly entries = signal<AutonomyEntry[]>([]);
  readonly error   = signal<string | null>(null);
  readonly busy    = signal<string | null>(null);
  readonly proposals = signal<AutonomyProposal[]>([]);
  readonly raisesConsequential = raisesConsequential;
  readonly levelByCode = LEVEL_BY_CODE;

  constructor() {
    effect(() => this.load(this.agentId()));
  }

  load(agentId: string): void {
    const base = `/api/v1/admin/ai/agents/${encodeURIComponent(agentId)}/autonomy`;
    this.sdk.get<Page<AutonomyEntry>>(base).subscribe({
      next: page => this.entries.set(page.items ?? []),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
    this.sdk.get<Page<AutonomyProposal>>(`${base}/proposals`).subscribe({
      next: page => this.proposals.set(page.items ?? []),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Accepts or rejects a proposal to raise a level (AH8-T9). */
  decideProposal(p: AutonomyProposal, accept: boolean): void {
    this.busy.set(p.id);
    this.error.set(null);
    this.sdk.post<unknown>(
      `/api/v1/admin/ai/autonomy/proposals/${encodeURIComponent(p.id)}/${accept ? 'accept' : 'reject'}`,
      { body: {} },
    ).subscribe({
      next: () => { this.busy.set(null); this.load(this.agentId()); },
      error: (e: ApiError) => { this.busy.set(null); this.error.set(this.lang.errorText(e)); this.load(this.agentId()); },
    });
  }

  private url(actionId: string): string {
    return `/api/v1/admin/ai/agents/${encodeURIComponent(this.agentId())}/autonomy/${encodeURIComponent(actionId)}`;
  }

  /** Saves a level, keeping the row's limits; `undoSeconds` and `dailyLimit` when given. */
  save(entry: AutonomyEntry, level: AutonomyLevel, undoSeconds?: number | null, dailyLimit?: number | null): void {
    const row = entry.row;
    this.busy.set(entry.action_id);
    this.error.set(null);
    this.sdk.put<AutonomyRow>(
      this.url(entry.action_id),
      { body: {
      level,
      undo_seconds:       undoSeconds ?? row?.undo_seconds ?? null,
      daily_limit:        dailyLimit === undefined ? (row?.daily_limit ?? null) : dailyLimit,
      money_cap_minor:    row?.money_cap_minor ?? null,
      currency:           row?.currency ?? null,
      owned_records_only: row?.owned_records_only ?? false,
      hours_start:        row?.hours_start ?? null,
      hours_end:          row?.hours_end ?? null,
      time_zone:          row?.time_zone ?? null,
      row_version:        row?.row_version ?? null,
    } },
    ).subscribe({
      next: () => { this.busy.set(null); this.load(this.agentId()); },
      error: (e: ApiError) => { this.busy.set(null); this.error.set(this.lang.errorText(e)); },
    });
  }

  clear(entry: AutonomyEntry): void {
    this.busy.set(entry.action_id);
    this.error.set(null);
    this.sdk.delete(this.url(entry.action_id)).subscribe({
      next: () => { this.busy.set(null); this.load(this.agentId()); },
      error: (e: ApiError) => { this.busy.set(null); this.error.set(this.lang.errorText(e)); },
    });
  }

  /** A number input's value, or `null` when empty. */
  numberOrNull(value: string): number | null {
    const n = Number(value);
    return value.trim() === '' || !Number.isFinite(n) ? null : n;
  }
}
