import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';

import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';

/** `tags::TaggedRecord`. */
export interface TaggedRecord {
  entity: string;
  record_id: string;
  label: string | null;
}

/**
 * B4-T4: every record carrying a tag, across entities, that the caller may
 * read (the server leaves out the rest), grouped by entity; each group links
 * to that entity's list filtered by the tag.
 */
@Component({
  selector: 'xrm-tag-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack tp">
      <base-page-header [heading]="'recordTags.pageTitle' | translate" />
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (groups().length === 0 && !error()) {
        <p class="tp-muted">{{ 'recordTags.pageEmpty' | translate }}</p>
      }
      @for (group of groups(); track group.entity) {
        <section class="tp-group" [attr.data-entity]="group.entity">
          <h2>
            <a [routerLink]="listRoute(group.entity)" [queryParams]="{ tag: tagId() }">{{ group.entity }}</a>
            <span class="tp-count">{{ group.records.length }}</span>
          </h2>
          <ul>
            @for (r of group.records; track r.record_id) {
              <li><a [routerLink]="formRoute(r.entity)" [queryParams]="{ id: r.record_id }">{{ r.label || r.record_id }}</a></li>
            }
          </ul>
        </section>
      }
    </section>
  `,
  styles: [`
    :host { display: block; }
    .tp { display: flex; flex-direction: column; gap: 0.75rem; }
    .tp h2, .tp h3 { margin-block: 0; }
    .tp-group ul { margin-block: 0.25rem; padding-inline-start: 1.25rem; }
    .tp-count { margin-inline-start: 0.5rem; color: var(--color-text-secondary); font-size: var(--text-body); }
    .tp-muted { color: var(--color-text-secondary); }
    .tp-error { color: var(--color-danger); }
  `],
})
export class TagPageComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  /** From the route, `/xrm/tags/:tagId`. */
  readonly tagId = input.required<string>();
  readonly records = signal<TaggedRecord[]>([]);
  readonly error = signal<string | null>(null);
  readonly groups = computed(() => {
    const byEntity = new Map<string, TaggedRecord[]>();
    for (const r of this.records()) byEntity.set(r.entity, [...(byEntity.get(r.entity) ?? []), r]);
    return [...byEntity.entries()].map(([entity, records]) => ({ entity, records }));
  });

  constructor() {
    effect(() => {
      const id = this.tagId();
      this.sdk.get<{ items: TaggedRecord[] }>(`/api/v1/tags/${encodeURIComponent(id)}/records`).subscribe({
        next: page => { this.error.set(null); this.records.set(page.items); },
        error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
      });
    });
  }

  listRoute(entity: string): string[] { return entityListRoute(entity); }
  formRoute(entity: string): string[] { return entityFormRoute(entity); }
}
