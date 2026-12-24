import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CopyComponent, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, PickListComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { WhatsAppTemplateComponent } from './whatsapp-template.component';
import { WhatsAppService, type WhatsAppTemplate } from './whatsapp.service';

/** One WhatsApp number: what Meta has to be told, and the templates Meta has approved for it. */
@Component({
  selector: 'xrm-whatsapp-number',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyComponent, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, PickListComponent, RouterLink, TranslatePipe, WhatsAppTemplateComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="number()?.name ?? ('whatsapp.one' | translate)" [crumb]="'whatsapp.title' | translate" crumbLink="/xrm/admin/whatsapp">
        @if (number()) {
          <button type="button" class="btn" data-fetch [disabled]="work.busy()" (click)="fetch()">{{ 'whatsapp.fetch' | translate }}</button>
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate">
            <a role="menuitem" routerLink="/xrm/entity/integration_system/form" [queryParams]="{ id: id() }">{{ 'whatsapp.settings' | translate }}</a>
          </base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (numbers.error() ?? templates.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (number()) {
        @if (meta.value(); as side) {
          <section class="card field-stack" data-meta><h2>{{ 'whatsapp.meta' | translate }}</h2>
            <p class="muted">{{ 'whatsapp.metaText' | translate }}</p>
            <dl class="facts">
              <dt>{{ 'whatsapp.metaAddress' | translate }}</dt><dd><code dir="ltr" data-address>{{ side.address }}</code>&ngsp;<base-copy [text]="side.address" /></dd>
              <dt>{{ 'whatsapp.metaToken' | translate }}</dt><dd><code dir="ltr" data-verify>{{ side.token }}</code>&ngsp;<base-copy [text]="side.token" /></dd>
            </dl>
          </section>
        }
        <h2>{{ 'whatsapp.templates' | translate }}</h2>
        @if (templates.value(); as all) {
          @if (all.length) {
            <div class="with-list">
              <base-pick-list [items]="choices()" [chosen]="open()?.id ?? null" [label]="'whatsapp.templates' | translate" (picked)="show($event)" />
              @if (open(); as one) { <xrm-whatsapp-template [template]="one" (saved)="reload()" /> }
            </div>
          } @else {
            <base-message kind="empty" [heading]="'whatsapp.noTemplates' | translate" [text]="'whatsapp.noTemplatesText' | translate"><button type="button" class="btn btn-primary" data-fetch-first [disabled]="work.busy()" (click)="fetch()">{{ 'whatsapp.fetch' | translate }}</button></base-message>
          }
        } @else { <base-message kind="loading" /> }
      } @else if (numbers.value()) { <base-message kind="empty" [heading]="'whatsapp.gone' | translate" /> }
      @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class WhatsAppNumberComponent {
  private readonly service = inject(WhatsAppService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input.required<string>();
  readonly template = input<string>();

  private readonly turn = signal(0);
  protected readonly numbers = answerTo(() => this.turn() + 1, () => this.service.numbers());
  protected readonly number = computed(() => this.numbers.value()?.find(one => one.id === this.id()));
  protected readonly templates = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.templates(id));
  protected readonly meta = answerTo(() => this.id(), id => this.service.metaSide(id));
  protected readonly open = computed(() => this.templates.value()?.find(one => one.id === this.template()) ?? this.templates.value()?.[0]);
  protected readonly choices = computed(() => this.templates.value()?.map(one => ({ id: one.id, name: one.name, note: this.languageOf(one) })) ?? []);
  protected readonly work = pageWork(() => this.reload());

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(template: string): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { template }, queryParamsHandling: 'merge' }); }

  protected async fetch(): Promise<void> {
    await this.work.run(this.service.fetch(this.id()), ({ added, updated, removed }) => this.lang.translate('whatsapp.fetchedNow', {
      added: this.format.number(added), updated: this.format.number(updated), removed: this.format.number(removed),
    }));
  }

  private languageOf({ language }: WhatsAppTemplate): string { return languageName(language, this.lang.intlLocale()); }
}

/** "English (United States)" for `en_US`; the code itself when it is none. */
export function languageName(code: string, locale: string): string {
  try { return new Intl.DisplayNames(locale, { type: 'language' }).of(code.replaceAll('_', '-')) ?? code; } catch { return code; }
}
