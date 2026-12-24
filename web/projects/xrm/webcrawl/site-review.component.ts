import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, type PickChoice, PickListComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, firstValueFrom } from 'rxjs';

import { SiteWords } from './site-words';
import { type Site, SitesService } from './sites.service';
import { TextChangesComponent } from './text-changes.component';

/** Published items whose page says something else since: for each, take the site's text or keep ours. */
@Component({
  selector: 'xrm-site-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PickListComponent, TextChangesComponent, TranslatePipe],
  template: `
    @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
    @else if (choices(); as all) {
      @if (all.length) {
        <div class="with-list">
          <base-pick-list [items]="all" [chosen]="open()" [label]="'webcrawl.tab.review' | translate" (picked)="open.set($event)" />
          <section class="card field-stack" data-testid="site-change">
            @if (page.value(); as one) {
              <div><h2 dir="auto">{{ one.item?.title || one.title || one.url_path }}</h2><p class="muted" dir="ltr">{{ one.url_path }}</p></div>
              @if (one.item; as item) { <xrm-text-changes [changes]="item" /> } @else { <p class="muted">{{ 'webcrawl.notYours' | translate }}</p> }
              @if (mayTake()) {
                <div class="btn-row-inline">
                  <button type="button" class="btn btn-primary" data-theirs [disabled]="busy()" (click)="decide('theirs', one.id)">{{ 'webcrawl.takeTheirs' | translate }}</button>
                  <button type="button" class="btn" data-ours [disabled]="busy()" (click)="decide('ours', one.id)">{{ 'webcrawl.keepOurs' | translate }}</button>
                </div>
              }
            } @else { <base-message [kind]="page.error() ? 'error' : 'loading'" [text]="page.error() ?? ''" (retry)="reload()" /> }
          </section>
        </div>
      } @else { <div class="card"><base-message kind="empty" icon="las la-check-circle" [heading]="'webcrawl.nothingToReview' | translate" [text]="'webcrawl.nothingToReviewText' | translate" /></div> }
    } @else { <base-message kind="loading" /> }
  `,
  styles: ':host { display: contents; } h2, p { margin: 0; }',
})
export class SiteReviewComponent {
  private readonly service = inject(SitesService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(SiteWords);

  readonly site = input.required<Site>();
  readonly mayTake = input(false);
  readonly changed = output();

  private readonly turn = signal(0);
  private readonly siteId = computed(() => this.site().id);
  protected readonly found = answerTo(() => ({ id: this.siteId(), turn: this.turn(), waiting: this.site().to_review }), ({ id }) => this.service.changes(id));
  protected readonly choices = computed<PickChoice[] | undefined>(() => this.found.value()?.map(one => ({ id: one.page_id, name: one.title || one.url_path, note: this.format.ago(one.changed_at) })));
  /** The change somebody picked, else the oldest. */
  protected readonly open = linkedSignal<PickChoice[] | undefined, string | null>({
    source: this.choices,
    computation: (all, before) => (all?.some(one => one.id === before?.value) ? before?.value : all?.at(0)?.id) ?? null,
  });
  private readonly asked = computed(() => { const page = this.open(); return page ? { site: this.siteId(), page, turn: this.turn() } : null; });
  private readonly text = answerTo(this.asked, ({ site, page }) => this.service.page(site, page));
  /** The open page; not the one before it, while its text is on the way. */
  protected readonly page = { value: computed(() => { const page = this.text.value(); return page?.id === this.open() ? page : null; }), error: this.text.error };

  protected readonly busy = signal(false);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async decide(whose: 'ours' | 'theirs', page: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(null);
    this.failed.set(null);
    try {
      const what: Observable<unknown> = whose === 'ours' ? this.service.keep(this.siteId(), page) : this.service.take(this.siteId(), [page], false);
      await firstValueFrom(what, { defaultValue: null });
      this.said.set(this.words.say(whose === 'ours' ? 'keptOurs' : 'tookTheirs'));
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
      this.reload();
      this.changed.emit();
    }
  }
}
