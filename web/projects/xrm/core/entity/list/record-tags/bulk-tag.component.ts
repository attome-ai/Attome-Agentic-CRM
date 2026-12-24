import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { PopoverComponent } from '@attome/base/ui';
import type { TagSuggestionItem } from '@attome/xrm/core/entity/kit';

/** `tags::BulkTagResult`. */
export interface BulkTagResult {
  changed: number;
  failed: { id: string; code: string }[];
}

/**
 * Puts a tag on the chosen records, or takes one off (B4-T4). A name that is
 * known is reused, a new one is made. The server checks each record like a
 * single change and says how many it could not change.
 */
@Component({
  selector: 'xrm-bulk-tag',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PopoverComponent, TranslatePipe],
  template: `
    <base-popover testId="bulk-tag" icon="las la-tags" [label]="'recordTags.bulkTag' | translate" [disabled]="disabled() || busy()" (opened)="start()">
      <form class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); add(name.value)">
        <label class="field">
          <span>{{ 'recordTags.label' | translate }}</span>
          <input #name type="text" maxlength="80" autocomplete="off" [placeholder]="'recordTags.add' | translate" (input)="suggest(name.value)" />
        </label>
        <button type="submit" class="btn btn-primary" [disabled]="busy() || !name.value.trim()">{{ 'recordTags.bulkAdd' | translate }}</button>
        @if (suggestions().length) {
          <ul class="chip-list">
            @for (tag of suggestions(); track tag.id) {
              <li><button type="button" class="btn btn-sm" [disabled]="busy()" [attr.data-remove]="tag.id" (click)="remove(tag)">
                {{ 'recordTags.bulkRemove' | translate: { tag: tag.name } }}
              </button></li>
            }
          </ul>
        }
        @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (error(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
    </base-popover>
  `,
  styles: ':host { display: contents; }',
})
export class BulkTagComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly recordIds = input.required<readonly string[]>();
  readonly disabled = input(false);
  readonly changed = output<BulkTagResult>();

  readonly busy = signal(false);
  readonly suggestions = signal<TagSuggestionItem[]>([]);
  readonly said = signal<string | null>(null);
  readonly error = signal<string | null>(null);

  protected start(): void {
    this.suggestions.set([]);
    this.said.set(null);
    this.error.set(null);
  }

  suggest(typed: string): void {
    const q = typed.trim();
    if (!q) { this.suggestions.set([]); return; }
    this.sdk.get<{ items: TagSuggestionItem[] }>('/api/v1/tags/suggest', { query: { q } }).subscribe({
      next: page => this.suggestions.set(page.items.slice(0, 5)),
      error: () => this.suggestions.set([]),
    });
  }

  add(typed: string): void {
    const name = typed.trim();
    if (name) this.send({ add: { name } });
  }

  remove(tag: TagSuggestionItem): void { this.send({ remove_tag_id: tag.id }); }

  private send(change: { add: { name: string } } | { remove_tag_id: string }): void {
    this.busy.set(true);
    this.error.set(null);
    this.said.set(null);
    const path = `/api/v1/${encodeURIComponent(this.entity())}/tags/bulk`;
    this.sdk.post<BulkTagResult>(path, { body: { ids: [...this.recordIds()], ...change } }).subscribe({
      next: result => {
        this.busy.set(false);
        this.said.set(this.lang.translate('recordTags.bulkResult', {
          count: result.failed.length, changed: this.format.number(result.changed), failed: this.format.number(result.failed.length),
        }));
        this.changed.emit(result);
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
