import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import {
  ComboComponent, type ComboOption, type DataColumn, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork,
} from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { forkJoin, map, of } from 'rxjs';

import { WEB_PAGES } from '../list/web-pages.component';
import { ContentAdminService } from '../services/content-admin.service';
import { RobotsFileComponent } from './robots-file.component';
import { SeoService, type SeoTopic } from './seo.service';

const LANGUAGES = ['ar', 'en'];

/** What the pages are about, topic by topic, each with the page that leads into it; and what search engines may read. */
@Component({
  selector: 'xrm-search-topics',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RobotsFileComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'searchTopics.title' | translate" [lead]="'searchTopics.lead' | translate">
        @if (topics.value()?.length) { <button type="button" class="btn-primary" data-new-topic (click)="edit(null)">{{ 'searchTopics.new' | translate }}</button> }
      </base-page-header>
      <base-outcome [work]="work" />
      <base-data-table testId="topics" sort="name" [columns]="columns()" [rows]="topics.value()" [error]="topics.error()" (retry)="reload()" [label]="'searchTopics.title' | translate"
                       [emptyHeading]="'searchTopics.none' | translate" [emptyText]="'searchTopics.noneText' | translate">
        <ng-template [baseRowActions]="topics.value()" let-row>
          <button type="button" class="btn btn-sm" [attr.data-edit]="row.id" (click)="edit(row)">{{ 'searchTopics.edit' | translate }}</button>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            <button type="button" role="menuitem" class="danger" [attr.data-delete]="row.id" (click)="remove(row)">{{ 'searchTopics.delete' | translate }}</button>
          </base-menu>
        </ng-template>
        <button emptyAction type="button" class="btn-primary" data-new-topic (click)="edit(null)">{{ 'searchTopics.new' | translate }}</button>
      </base-data-table>
      <xrm-robots-file [hosts]="hosts()" />
    </section>

    @if (open(); as what) {
      <base-modal testId="topic" [open]="true" [heading]="(what.topic ? 'searchTopics.editTitle' : 'searchTopics.new') | translate" (closed)="open.set(null)">
        <form id="topic" class="field-stack" (submit)="$event.preventDefault(); keep()">
          <base-outcome [work]="work" />
          <label class="field"><span>{{ 'searchTopics.name' | translate }}</span>
            <input type="text" dir="auto" autocomplete="off" required maxlength="200" data-topic="name" [value]="name()" (input)="name.set($any($event.target).value)" />
            <span class="hint">{{ 'searchTopics.nameHint' | translate }}</span></label>
          <label class="field"><span>{{ 'searchTopics.language' | translate }}</span>
            <select data-topic="language" (change)="language.set($any($event.target).value)">
              @for (one of languages(); track one) { <option [value]="one" [selected]="one === language()">{{ nameOf(one) }}</option> }
            </select></label>
          <div class="field"><label for="topic-page">{{ 'searchTopics.page' | translate }}</label>
            <base-combo inputId="topic-page" testId="topic-page" [options]="pages.value() ?? []" [loading]="pages.loading()" [value]="page()" (valueChange)="page.set($event)" [placeholder]="'searchTopics.noPage' | translate" />
            <span class="hint">{{ 'searchTopics.pageHint' | translate }}</span></div>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="open.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="topic" class="btn-primary" [disabled]="work.busy()">{{ 'searchTopics.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class SearchTopicsComponent {
  private readonly seo = inject(SeoService);
  private readonly content = inject(ContentAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());
  protected readonly topics = answerTo(() => this.turn() + 1, () => this.seo.topics());
  private readonly spaces = answerTo(() => 1, () => this.content.spaces());
  /** Every page there is, by its title. */
  protected readonly pages = answerTo(() => this.spaces.value(), spaces => (spaces.length ? forkJoin(spaces.map(({ id }) => this.content.pages(id))) : of([])).pipe(
    map(lists => lists.flat().map(({ id, title, url_path }): ComboOption => ({ value: id, label: title, note: url_path })))));
  protected readonly hosts = computed(() => (this.spaces.value() ?? []).flatMap(({ domain }) => (domain ? [domain] : [])));

  protected readonly columns = computed<DataColumn<SeoTopic>[]>(() => [
    { key: 'name', label: this.say('name') },
    { key: 'language', label: this.say('language'), value: ({ language }) => this.nameOf(language) },
    {
      key: 'page', label: this.say('page'), value: ({ pillar_page_ref: page }) => (page ? this.pages.value()?.find(({ value }) => value === page)?.label ?? this.lang.translate('names.record') : null),
      link: ({ pillar_page_ref: page }) => (page ? `${WEB_PAGES}/${page}` : null),
    },
  ]);

  // ── One topic ────────────────────────────────────────────────

  protected readonly open = signal<{ topic: SeoTopic | null } | null>(null);
  protected readonly name = signal('');
  protected readonly language = signal('');
  protected readonly page = signal<string | null>(null);
  protected readonly languages = computed(() => [...new Set([...LANGUAGES, this.language()])]);

  protected nameOf(language: string): string { return new Intl.DisplayNames([this.lang.intlLocale()], { type: 'language' }).of(language) ?? language; }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected edit(topic: SeoTopic | null): void {
    this.work.clear();
    this.name.set(topic?.name ?? '');
    this.language.set(topic?.language ?? (this.lang.current() === 'ar' ? 'ar' : 'en'));
    this.page.set(topic?.pillar_page_ref ?? null);
    this.open.set({ topic });
  }

  protected async keep(): Promise<void> {
    const topic = this.open()?.topic;
    const name = this.name().trim();
    if (!name) return;
    const body = { name, language: this.language(), pillar_page_ref: this.page() };
    const kept = await this.work.run(topic ? this.seo.updateTopic(topic.id, body, topic.row_version) : this.seo.createTopic(body), this.lang.translate('searchTopics.saved', { name }));
    if (kept) this.open.set(null);
  }

  protected async remove({ id, name }: SeoTopic): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.lang.translate('searchTopics.deleteAsk', { name }), message: this.say('deleteText'), confirmText: this.say('delete'), variant: 'danger' });
    if (sure) await this.work.run(this.seo.deleteTopic(id), this.lang.translate('searchTopics.deleted', { name }));
  }

  private say(key: string): string { return this.lang.translate(`searchTopics.${key}`); }
}
