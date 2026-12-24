import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { ApiError, AuthService, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';

import { NoteTextComponent } from './note-text.component';

/** The reactions a note or reply offers. */
export const REACTIONS = ['👍', '❤️', '🎉', '✅', '👀'] as const;

/** Reaction to the users who gave it. */
export type ReactionMap = Record<string, string[]>;

/** The stored `reactions` text (JSON) as a map; anything else is empty. Pure. */
export function parseReactions(raw: unknown): ReactionMap {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: ReactionMap = {};
  for (const [emoji, users] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(users)) {
      const ids = users.filter((u): u is string => typeof u === 'string');
      if (ids.length) out[emoji] = ids;
    }
  }
  return out;
}

/** `map` with `user`'s `emoji` reaction added, or removed if given. Pure. */
export function toggleReaction(map: ReactionMap, emoji: string, user: string): ReactionMap {
  const users = map[emoji] ?? [];
  const next = users.includes(user) ? users.filter(u => u !== user) : [...users, user];
  const out: ReactionMap = { ...map };
  if (next.length) out[emoji] = next; else delete out[emoji];
  return out;
}

/** The note or reply this stands under. */
export interface ThreadItem {
  entity: 'note' | 'note_reply';
  id: string;
  reactions?: unknown;
  rowVersion?: number;
  /** Notes only. */
  resolved?: boolean;
}

/** One earlier text of the item. */
export interface TextVersion {
  id: string;
  at: string;
  /** Who replaced it. */
  by: string | null;
  text: string;
}

/**
 * What stands under a note or a reply: the reactions given, one more to give,
 * and, when asked for, its earlier texts. `toggleHistory` and
 * `toggleResolved` are for the item's own menu. Every change is made at the
 * item's row version; a stale one reads the item again and applies the change
 * once more, so two people reacting at once both count.
 */
@Component({
  selector: 'xrm-note-thread',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MomentPipe, NoteTextComponent, TranslatePipe],
  template: `
    <div class="nt">
      @for (emoji of given(); track emoji) {
        <button type="button" class="chip" data-testid="note-reaction" [attr.data-tone]="mine(emoji) ? 'accent' : null" [attr.aria-pressed]="mine(emoji)"
                [disabled]="busy()" (click)="react(emoji)">{{ emoji }} {{ count(emoji) }}</button>
      }
      <base-menu [label]="'notes.react' | translate" icon="las la-smile" iconOnly buttonClass="icon-btn" align="start" testId="note-react">
        <div class="nt-choices">
          @for (emoji of choices; track emoji) {
            <button type="button" role="menuitemcheckbox" [attr.aria-checked]="mine(emoji)" [disabled]="busy()" (click)="react(emoji)">{{ emoji }}</button>
          }
        </div>
      </base-menu>
      <ng-content />
    </div>
    @if (error(); as message) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
    }
    @if (showHistory()) {
      <ol class="timeline" data-testid="note-history">
        @for (version of history(); track version.id) {
          <li>
            <span class="row-note">{{ version.at | moment }}@if (version.by) { · {{ version.by }} }</span>
            <xrm-note-text class="quoted" [text]="version.text" />
          </li>
        } @empty {
          <li class="muted">{{ (loadingHistory() ? 'ui.loading' : 'notes.noEdits') | translate }}</li>
        }
      </ol>
    }
  `,
  styles: `
    :host { display: grid; gap: .5rem; }
    .nt { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; }
    .nt .chip { border: 0; cursor: pointer; }
    .nt-choices { display: flex; }
    .nt-choices > button { justify-content: center; inline-size: 2.5rem; font-size: 1.125rem; }
    .nt-choices > button::after { display: none; }
    .nt-choices > [aria-checked='true'] { background: var(--color-accent-soft); }
    p { margin: 0; }
  `,
})
export class NoteThreadComponent {
  private readonly entities = inject(EntityService);
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);

  readonly item = input.required<ThreadItem>();
  /** The item was changed here. */
  readonly changed = output<void>();

  protected readonly choices = REACTIONS;
  readonly reactions = linkedSignal(() => parseReactions(this.item().reactions));
  protected readonly given = computed(() => Object.keys(this.reactions()));
  private readonly rowVersion = linkedSignal(() => this.item().rowVersion);
  readonly resolved = linkedSignal(() => this.item().resolved === true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly showHistory = signal(false);
  protected readonly loadingHistory = signal(false);
  readonly history = signal<TextVersion[]>([]);

  private readonly me = computed(() => this.auth.userId() ?? '');

  protected count(emoji: string): number {
    return this.reactions()[emoji]?.length ?? 0;
  }

  protected mine(emoji: string): boolean {
    return this.reactions()[emoji]?.includes(this.me()) ?? false;
  }

  react(emoji: string): void {
    const user = this.me();
    if (!user) return;
    this.change(current => ({ reactions: JSON.stringify(toggleReaction(parseReactions(current['reactions']), emoji, user)) }));
  }

  toggleResolved(): void {
    const resolve = !this.resolved();
    this.change(() => ({
      is_resolved: resolve,
      resolved_at: resolve ? new Date().toISOString() : null,
      resolved_by: resolve ? this.me() || null : null,
    }));
  }

  toggleHistory(): void {
    this.showHistory.update(open => !open);
    if (!this.showHistory()) return;
    const { entity, id } = this.item();
    this.loadingHistory.set(true);
    this.entities.fieldHistory(entity, id, 'note_text').subscribe({
      next: page => {
        this.loadingHistory.set(false);
        this.history.set(page.items.flatMap(change => change.fields
          .filter(field => field.field_name === 'note_text' && !field.masked && field.old_value)
          .map(field => ({ id: change.audit_id, at: change.changed_on, by: change.user_display_name ?? null, text: String(field.old_value) }))));
      },
      error: (e: ApiError) => {
        this.showHistory.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /**
   * Saves what `build` makes from the item's current values, at its row
   * version; on a stale one, reads the item again and builds once more.
   */
  private change(build: (current: Record<string, unknown>) => Record<string, unknown>, again = false): void {
    const { entity, id } = this.item();
    this.busy.set(true);
    this.error.set(null);
    this.entities.update(entity, id, build({ reactions: JSON.stringify(this.reactions()) }), this.rowVersion()).subscribe({
      next: record => {
        this.read(record.data, record.row_version);
        this.busy.set(false);
        this.changed.emit();
      },
      error: (e: ApiError) => {
        if (again || e.status !== 409) return this.fail(e);
        this.entities.get(entity, id).subscribe({
          next: fresh => {
            this.read(fresh.data, fresh.row_version);
            this.change(build, true);
          },
          error: (e2: ApiError) => this.fail(e2),
        });
      },
    });
  }

  private read(data: Record<string, unknown>, rowVersion: number): void {
    this.reactions.set(parseReactions(data['reactions']));
    if ('is_resolved' in data) this.resolved.set(data['is_resolved'] === true);
    this.rowVersion.set(rowVersion);
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.error.set(this.lang.errorText(e));
  }
}
