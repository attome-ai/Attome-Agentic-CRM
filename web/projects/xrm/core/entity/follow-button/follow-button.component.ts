import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal } from '@angular/core';
import { ApiError, AuthService, LangService, TranslatePipe } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { Outcome } from '@attome/xrm/core/entity/kit';

/** The platform entity a follow is stored in (`changesets/platform/0032-attome-api-follow.json`). */
export const FOLLOW_ENTITY = 'follow';

/**
 * C2-T2: "Follow" in a record's More menu. A follow is a `follow` record of
 * the signed-in person naming this record; while it exists they hear about
 * the record's changes (C2-T1) and see them in their feed (C3-T1). Pressing
 * again removes it. The server decides who may follow what: a record they
 * cannot read cannot be followed.
 */
@Component({
  selector: 'xrm-follow-button',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (loaded()) {
      <button type="button" role="menuitem" data-testid="follow-toggle" [disabled]="busy()"
              [attr.title]="(followId() ? 'follow.unfollowHint' : 'follow.followHint') | translate" (click)="toggle()">
        <i [class]="followId() ? 'las la-bell-slash' : 'las la-bell'" aria-hidden="true"></i>{{ (followId() ? 'follow.unfollow' : 'follow.follow') | translate }}
      </button>
    }
  `,
  styles: ':host { display: contents; }',
})
export class FollowButtonComponent {
  private readonly entities = inject(EntityService);
  private readonly auth     = inject(AuthService);
  private readonly lang     = inject(LangService);

  /** Logical name of the record's entity. */
  readonly entity   = input.required<string>();
  /** The record's id. */
  readonly recordId = input.required<string>();
  readonly said     = output<Outcome>();

  /** The caller's follow of this record, when there is one. */
  readonly followId = signal<string | null>(null);
  readonly loaded   = signal(false);
  readonly busy     = signal(false);

  constructor() {
    effect(onCleanup => {
      const entity = this.entity();
      const record = this.recordId();
      const user = this.auth.userId();
      this.loaded.set(false);
      this.followId.set(null);
      if (!user) return;
      const sub = this.entities.list(FOLLOW_ENTITY, {
        filters: [
          { field: 'user_id', op: 'eq', value: user },
          { field: 'entity_name', op: 'eq', value: entity },
          { field: 'record_id', op: 'eq', value: record },
        ],
        limit: 1,
      }).subscribe({
        next: page => {
          this.followId.set(page.data[0]?.id || null);
          this.loaded.set(true);
        },
        // Following is an addition to the record: when it cannot be read, it is not offered.
        error: () => this.loaded.set(false),
      });
      onCleanup(() => sub.unsubscribe());
    });
  }

  toggle(): void {
    const user = this.auth.userId();
    if (this.busy() || !user) return;
    this.busy.set(true);
    const current = this.followId();
    if (current) {
      this.entities.delete(FOLLOW_ENTITY, current).subscribe({
        next: () => this.now(null, 'follow.stopped'),
        error: (e: ApiError) => this.fail(e),
      });
      return;
    }
    this.entities.create(FOLLOW_ENTITY, { user_id: user, entity_name: this.entity(), record_id: this.recordId() }).subscribe({
      next: made => this.now(made.id || null, 'follow.started'),
      error: (e: ApiError) => this.fail(e),
    });
  }

  private now(followId: string | null, key: string): void {
    this.followId.set(followId);
    this.busy.set(false);
    this.said.emit({ tone: 'good', text: this.lang.translate(key) });
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    const refused = e.kind === 'forbidden' || e.kind === 'not_found';
    this.said.emit({ tone: 'danger', text: this.lang.translate(refused ? 'follow.error.notAllowed' : 'follow.error.failed') });
  }
}
