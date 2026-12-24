import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SdkService, TranslatePipe } from '@attome/base';

import { entityFormRoute } from '@attome/xrm/core/entity/data';

/** One step of a record's path up its tree. */
export interface AncestorStep {
  id: string;
  label: string;
}

/** `GET /api/v1/{entity}/{id}/ancestors` rows, nearest first. */
interface AncestorRow {
  id: string;
  data: Record<string, unknown>;
}

/** The fields a record's name is read from, in order. */
const NAME_FIELDS = ['name', 'title', 'full_name', 'display_name', 'subject'];

/** A record's display name: its first name-like text field, or an empty text. */
export function recordLabel(row: AncestorRow): string {
  for (const field of NAME_FIELDS) {
    const value = row.data?.[field];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/**
 * A17-T5: where a record sits in its entity's tree, root first, each step a
 * link to that record. Shows nothing for an entity without a hierarchy (the
 * route answers 422) or a record at the root.
 */
@Component({
  selector: 'xrm-record-ancestors',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TranslatePipe],
  template: `
    @if (steps().length) {
      <nav [attr.aria-label]="'recordTree.path' | translate" data-ancestors>
        @for (step of steps(); track step.id) {
          <span class="flip-rtl" aria-hidden="true">›</span>
          <a dir="auto" [routerLink]="formRoute()" [queryParams]="{ id: step.id }">{{ step.label || ('names.unnamed' | translate) }}</a>
        }
      </nav>
    }
  `,
  styles: 'nav { display: flex; flex-wrap: wrap; gap: 0 .375rem; padding-inline-start: .375rem; }',
})
export class RecordAncestorsComponent {
  private readonly sdk = inject(SdkService);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly steps = signal<AncestorStep[]>([]);

  constructor() {
    effect(() => {
      const entity = this.entity();
      const id = this.recordId();
      untracked(() => this.load(entity, id));
    });
  }

  formRoute(): unknown[] {
    return entityFormRoute(this.entity());
  }

  private load(entity: string, id: string): void {
    this.steps.set([]);
    this.sdk.get<{ items: AncestorRow[] }>(
      `/api/v1/${encodeURIComponent(entity)}/${encodeURIComponent(id)}/ancestors`,
    ).subscribe({
      // Nearest first from the server; a path reads from the root.
      next: page => this.steps.set([...page.items].reverse().map(row => ({ id: row.id, label: recordLabel(row) }))),
      // An entity without a tree, or no access: no path to show.
      error: () => this.steps.set([]),
    });
  }
}
