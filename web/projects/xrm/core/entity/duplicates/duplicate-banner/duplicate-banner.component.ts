import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { DuplicateCandidate, DuplicatesService, MergeResponse } from '@attome/xrm/core/admin/data';
import { DuplicateNotice, entityFormRoute } from '@attome/xrm/core/entity/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { MergeDialogComponent } from '../merge-dialog/merge-dialog.component';
import { MergeUndoBarComponent } from '../merge-dialog/merge-undo-bar.component';

/**
 * D-432 / M13 — the record form's duplicate banner, in two parts.
 *
 * 1. A15-T4: what the last save found (`notice`). A refused save lists the
 *    records it matches (links), says how many more exist that the person
 *    cannot see, and, when the rule is `allow_with_reason`, asks for the
 *    reason and saves again with it (`Attome-Duplicate-Reason`). A save that
 *    went through under a `warn` rule lists the same.
 * 2. The open candidates the sweep found for this record
 *    (`GET /api/v1/data/duplicates/for-record`; no admin gate, only read
 *    access to the record), each with a Merge button that opens the
 *    side-by-side merge dialog (A15-T10). Nothing shows until the record is
 *    saved (`recordId` is `null` on a create form).
 */
@Component({
  selector: 'xrm-duplicate-banner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MergeDialogComponent, MergeUndoBarComponent, MessageComponent, RecordNameComponent, RouterLink, TranslatePipe],
  styles: ':host { display: contents; }',
  template: `
    @if (notice(); as n) {
      <div class="notice" role="alert" data-duplicate-notice [attr.data-tone]="n.refused ? 'danger' : 'warning'">
        <i class="las la-clone" aria-hidden="true"></i>
        <div>
          {{ (!n.refused ? 'duplicateBanner.savedWithMatches' : n.action === 'allow_with_reason' ? 'duplicateBanner.needsReason' : 'duplicateBanner.blocked') | translate }}
          @if (n.matches.length) {
            <ul>
              @for (m of n.matches; track m.record_id) {
                <li>
                  <!-- A new tab: what was typed here stays. -->
                  <a [routerLink]="formRoute()" [queryParams]="{ id: m.record_id }" target="_blank"><xrm-record-name [entity]="entity()" [id]="m.record_id" /></a>
                  ({{ 'duplicateBanner.matchBy' | translate: { rule: m.rule_name, score: format.percent(m.score) } }})
                </li>
              }
            </ul>
          }
          @if (n.hidden > 0) { <p data-duplicate-hidden>{{ 'duplicateBanner.hidden' | translate: { count: n.hidden } }}</p> }
          @if (n.refused && n.action === 'allow_with_reason') {
            <form class="with-buttons" (submit)="$event.preventDefault(); submitReason()">
              <input type="text" dir="auto" data-duplicate-reason [placeholder]="'duplicateBanner.reasonLabel' | translate"
                     [attr.aria-label]="'duplicateBanner.reasonLabel' | translate" [value]="reason()" (input)="reason.set($any($event.target).value)" />
              <button type="submit" class="btn" [disabled]="!reason().trim()">{{ 'duplicateBanner.saveAnyway' | translate }}</button>
            </form>
          }
        </div>
      </div>
    }

    @if (lastMergeId(); as mergeId) {
      @defer (on immediate) {
        <xrm-merge-undo-bar [entity]="entity()" [mergeId]="mergeId" (undone)="onUndone()" (closed)="lastMergeId.set(null)" />
      }
    }
    <!-- The dialog and the Undo bar load on first use: they stay out of the form's chunk. -->
    @if (merging(); as c) {
      @defer (on immediate) {
        <xrm-merge-dialog [entity]="entity()" [survivorId]="recordId()!" [mergedId]="otherRecordId(c)"
                          [candidateId]="c.id" (merged)="onMerged($event)" (cancelled)="merging.set(null)" />
      } @loading (after 200ms) {
        <base-message kind="loading" [rows]="2" />
      }
    }
    <!-- D-432: open candidates the sweep found for this record. -->
    @if (!dismissed() && candidates().length) {
      <div class="notice" data-tone="warning" data-duplicate-candidates>
        <i class="las la-clone" aria-hidden="true"></i>
        <div>
          {{ 'duplicateBanner.possible' | translate: { count: candidates().length } }}
          <ul>
            @for (c of candidates(); track c.id) {
              <li>
                <a [routerLink]="formRoute()" [queryParams]="{ id: otherRecordId(c) }" target="_blank"><xrm-record-name [entity]="entity()" [id]="otherRecordId(c)" /></a>
                ({{ 'duplicateBanner.score' | translate: { score: format.percent(c.score) } }})
                <button type="button" class="btn-link" data-duplicate-merge (click)="merging.set(c)">{{ 'duplicateBanner.merge' | translate }}</button>
              </li>
            }
          </ul>
        </div>
        <button type="button" class="icon-btn" [attr.aria-label]="'ui.close' | translate" (click)="dismissed.set(true)"><i class="las la-times" aria-hidden="true"></i></button>
      </div>
    }
  `,
})
export class DuplicateBannerComponent {
  private readonly svc = inject(DuplicatesService);
  protected readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly recordId = input<string | null>(null);
  /** A15-T4: the last save's duplicate refusal or warning. */
  readonly notice = input<DuplicateNotice | null>(null);
  /** The person gave the reason an `allow_with_reason` rule asks for. */
  readonly saveWithReason = output<string>();
  /** A merge (or its undo) changed the open record; the form reloads it. */
  readonly changed = output<void>();

  readonly candidates = signal<DuplicateCandidate[]>([]);
  readonly dismissed = signal(false);
  readonly reason = signal('');
  /** The candidate whose merge dialog is open. */
  readonly merging = signal<DuplicateCandidate | null>(null);
  /** The last merge made here, for its Undo bar. */
  readonly lastMergeId = signal<string | null>(null);
  readonly formRoute = computed(() => entityFormRoute(this.entity()));

  constructor() {
    effect(() => {
      const entity = this.entity();
      const recordId = this.recordId();
      this.dismissed.set(false);
      this.merging.set(null);
      if (!recordId) {
        this.candidates.set([]);
        return;
      }
      this.loadCandidates(entity, recordId);
    });
    // A new notice asks for a new reason.
    effect(() => {
      this.notice();
      this.reason.set('');
    });
  }

  private loadCandidates(entity: string, recordId: string): void {
    // Best-effort: a lookup failure just hides the list rather than adding a
    // second error state on top of the form's own.
    this.svc.candidatesForRecord(entity, recordId).subscribe({
      next: items => this.candidates.set(items),
      error: () => this.candidates.set([]),
    });
  }

  otherRecordId(c: DuplicateCandidate): string {
    return c.record_a === this.recordId() ? c.record_b : c.record_a;
  }

  submitReason(): void {
    const reason = this.reason().trim();
    if (reason) this.saveWithReason.emit(reason);
  }

  onMerged(result: MergeResponse): void {
    this.merging.set(null);
    this.lastMergeId.set(result.merge_log_id);
    this.changed.emit();
    this.refresh();
  }

  onUndone(): void {
    this.lastMergeId.set(null);
    this.changed.emit();
    this.refresh();
  }

  private refresh(): void {
    const id = this.recordId();
    if (id) this.loadCandidates(this.entity(), id);
  }
}
