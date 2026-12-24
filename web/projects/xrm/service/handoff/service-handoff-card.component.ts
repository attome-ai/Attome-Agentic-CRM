import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { ModalComponent, StatusComponent } from '@attome/base/ui';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { ServiceHandoff, ServiceHandoffService, canHandBack, partyEntity, partyIcon } from './service-handoff.service';

/**
 * AI7-T6: who handed a ticket to whom (an agent, a person or a queue), what it
 * is about and why, while that hand-off is waiting or being worked on. A
 * waiting one is taken here, and one an agent made can go back to it with a
 * note. Nothing for a ticket nobody handed over.
 */
@Component({
  selector: 'xrm-service-handoff-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, MomentPipe, RecordNameComponent, StatusComponent, TranslatePipe],
  template: `
    @if (error(); as message) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
    }
    @if (open(); as h) {
      <section class="card" [attr.data-handoff]="h.id" aria-labelledby="handoff-title">
        <div class="section-header">
          <h2 id="handoff-title">{{ 'serviceHandoff.title' | translate }}</h2>
          <base-status [state]="h.status" [label]="'serviceHandoff.status.' + h.status | translate" />
        </div>
        <dl class="facts">
          <dt>{{ 'serviceHandoff.from' | translate }}</dt>
          <dd data-from><i [class]="icon(h.from_kind)" aria-hidden="true"></i> <xrm-record-name [entity]="entity(h.from_kind)" [id]="h.from_ref" />, {{ h.created_at | moment }}</dd>
          <dt>{{ 'serviceHandoff.to' | translate }}</dt>
          <dd data-to><i [class]="icon(h.to_kind)" aria-hidden="true"></i> <xrm-record-name [entity]="entity(h.to_kind)" [id]="h.to_ref" /></dd>
          <dt>{{ 'serviceHandoff.summary' | translate }}</dt><dd class="as-written" dir="auto">{{ h.summary }}</dd>
          <dt>{{ 'serviceHandoff.reasoning' | translate }}</dt><dd class="as-written" dir="auto">{{ h.reasoning }}</dd>
        </dl>
        @if (h.status === 'pending' || backable(h)) {
          <p class="btn-row">
            @if (h.status === 'pending') {
              <button type="button" class="btn-primary" data-testid="handoff-accept" [disabled]="busy()" (click)="accept(h)">{{ 'serviceHandoff.accept' | translate }}</button>
            }
            @if (backable(h)) {
              <button type="button" class="btn" data-testid="handoff-back" [disabled]="busy()" (click)="handingBack.set(true)">{{ 'serviceHandoff.handBack' | translate }}</button>
            }
          </p>
        }
      </section>
      <base-modal [open]="handingBack()" [heading]="'serviceHandoff.handBack' | translate" [lead]="'serviceHandoff.handBackLead' | translate"
                  testId="handoff-note" (closed)="handingBack.set(false)">
        <form id="handoff-note-form" class="field-stack" (submit)="$event.preventDefault(); handBack(h)">
          <label class="field">
            <span>{{ 'serviceHandoff.note' | translate }}</span>
            <textarea rows="4" required dir="auto" [value]="note()" [attr.aria-invalid]="noteMissing() || null" (input)="note.set($any($event.target).value)"></textarea>
            @if (noteMissing()) { <span class="field-error" role="alert" data-note-required>{{ 'serviceHandoff.noteRequired' | translate }}</span> }
          </label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="handingBack.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="handoff-note-form" class="btn-primary" [disabled]="busy()">{{ 'serviceHandoff.handBack' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: [`
    :host { display: contents; }
    .as-written { white-space: pre-wrap; }
    .btn-row { margin: 1rem 0 0; }
  `],
})
export class ServiceHandoffCardComponent {
  private readonly handoffs = inject(ServiceHandoffService);
  private readonly lang = inject(LangService);

  /** The ticket's id. */
  readonly ticketId = input.required<string>();
  /** The hand-off was taken or given back, which changes who the ticket is with. */
  readonly changed = output<void>();

  /** The ticket's latest hand-off. */
  readonly handoff = signal<ServiceHandoff | null>(null);
  protected readonly open = computed(() => {
    const latest = this.handoff();
    return latest?.status === 'pending' || latest?.status === 'accepted' ? latest : null;
  });
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly handingBack = signal(false);
  readonly note = signal('');
  readonly noteMissing = signal(false);

  protected readonly icon = partyIcon;
  protected readonly entity = partyEntity;
  protected readonly backable = canHandBack;

  constructor() {
    effect(() => {
      this.ticketId();
      untracked(() => this.load());
    });
  }

  private load(): void {
    this.handoffs.forTicket(this.ticketId()).subscribe({
      next: page => this.handoff.set(page.items[0] ?? null),
      // A deployment without agents has no hand-offs: nothing to show.
      error: (e: ApiError) => this.error.set(e.status === 404 ? null : this.lang.errorText(e)),
    });
  }

  accept(h: ServiceHandoff): void {
    this.busy.set(true);
    this.handoffs.accept(h).subscribe({ next: () => this.done(), error: (e: ApiError) => this.failed(e) });
  }

  handBack(h: ServiceHandoff): void {
    const note = this.note().trim();
    this.noteMissing.set(!note);
    if (!note) return;
    this.busy.set(true);
    this.handoffs.handBack(h, note).subscribe({ next: () => this.done(), error: (e: ApiError) => this.failed(e) });
  }

  private done(): void {
    this.busy.set(false);
    this.handingBack.set(false);
    this.note.set('');
    this.error.set(null);
    this.load();
    this.changed.emit();
  }

  private failed(e: ApiError): void {
    this.busy.set(false);
    this.handingBack.set(false);
    this.error.set(this.lang.errorText(e));
  }
}
