import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { compareText, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

/** `tags::TaggedRecord`. */
export interface TaggedRecord {
  entity: string;
  record_id: string;
  label: string | null;
}

/** So many records of a type stand in its card; its list has them all. */
const IN_CARD = 8;
/** The newest records the server names. */
const MOST = 200;

/** Every record a tag is on: a card for each record type, with the way to that type's list of them. */
@Component({
  selector: 'xrm-tag-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="name() ? ('recordTags.pageNamed' | translate: { tag: name() }) : ('recordTags.pageTitle' | translate)" [lead]="lead() | translate" />
      @if (found.problem()?.kind === 'not_found') {
        <base-message kind="empty" icon="las la-tag" data-gone [heading]="'recordTags.gone' | translate" [text]="'recordTags.goneText' | translate" />
      } @else if (found.error(); as message) {
        <base-message kind="error" [text]="message" (retry)="turn.set(turn() + 1)" />
      } @else if (found.value()) {
        @if (groups().length) {
          <ul class="card-grid">
            @for (group of groups(); track group.entity) {
              <li class="card" [attr.data-type]="group.entity">
                <h2>{{ group.name }}&ngsp;<span class="count">{{ group.count }}</span></h2>
                <ul class="row-list">
                  @for (one of group.records; track one.record_id) {
                    <li><a class="cell-link" dir="auto" [routerLink]="form(one.entity)" [queryParams]="{ id: one.record_id }">{{ one.label || ('names.unnamed' | translate) }}</a></li>
                  }
                  <li><a data-list [routerLink]="list(group.entity)" [queryParams]="{ tag: tagId() }">{{ (group.more ? 'recordTags.allInList' : 'recordTags.asList') | translate }}</a></li>
                </ul>
              </li>
            }
          </ul>
        } @else {
          <base-message kind="empty" icon="las la-tag" [heading]="'recordTags.pageEmpty' | translate" [text]="'recordTags.pageEmptyText' | translate" />
        }
      } @else {
        <base-message kind="loading" />
      }
    </section>
  `,
})
export class TagPageComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly menu = inject(MenuService);
  private readonly names = inject(RecordNames);

  /** The tag, from the address. */
  readonly tagId = input.required<string>();
  /** What it is called: whoever leads here says so (`?name=`). */
  readonly name = input<string>();

  protected readonly form = entityFormRoute;
  protected readonly list = entityListRoute;
  protected readonly turn = signal(0);
  protected readonly found = answerTo(
    () => ({ id: this.tagId(), turn: this.turn() }),
    ({ id }) => this.sdk.get<{ items: TaggedRecord[] }>(`/api/v1/tags/${encodeURIComponent(id)}/records`),
  );
  protected readonly lead = computed(() => ((this.found.value()?.items.length ?? 0) < MOST ? 'recordTags.pageLead' : 'recordTags.pageLeadMost'));

  protected readonly groups = computed(() => {
    const byType = new Map<string, TaggedRecord[]>();
    for (const one of this.found.value()?.items ?? []) byType.set(one.entity, [...(byType.get(one.entity) ?? []), one]);
    return [...byType].map(([entity, records]) => ({
      entity, name: this.typeName(entity), count: this.format.number(records.length), records: records.slice(0, IN_CARD), more: records.length > IN_CARD,
    })).sort((a, b) => compareText(a.name, b.name, this.lang.intlLocale()));
  });

  private typeName(entity: string): string { return this.menu.listName(entity) ?? this.names.type(entity)?.name ?? ''; }
}
