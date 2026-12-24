import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboComponent, type ComboOption, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { SeoService } from './seo.service';
import { lineChanges } from './seo-text';

/** The most a file may hold (`attome_content::seo::site::MAX_ROBOTS_CHARS`). */
const MOST = 20_000;
/** A host name, as the server takes it. */
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;

/**
 * What search engines may read of one site: its robots.txt, and below it what
 * they really get, which always closes the addresses that are for staff.
 */
@Component({
  selector: 'xrm-robots-file',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, OutcomeComponent, TranslatePipe],
  template: `
    <section class="card field-stack" data-testid="robots">
      <div><h2>{{ 'searchTopics.robots.title' | translate }}</h2><p class="muted">{{ 'searchTopics.robots.lead' | translate }}</p></div>
      <base-outcome [work]="work" />
      <div class="field"><label for="robots-site">{{ 'searchTopics.robots.site' | translate }}</label>
        <base-combo free required inputId="robots-site" testId="robots-site" [options]="sites()" [value]="site()" (valueChange)="choose($event)" />
        @if (site() && !host()) { <span class="field-error">{{ 'searchTopics.robots.notASite' | translate }}</span> }</div>
      @if (shown(); as file) {
        <label class="field"><span>{{ 'searchTopics.robots.rules' | translate }}</span>
          <textarea rows="8" dir="ltr" spellcheck="false" class="mono-input" data-robots="body" [attr.maxlength]="most" [value]="body()" (input)="body.set($any($event.target).value)"></textarea></label>
        <div><button type="button" class="btn-primary" data-robots="save" [disabled]="work.busy() || !changed()" (click)="save()">{{ 'searchTopics.save' | translate }}</button></div>
        <details class="more"><summary>{{ 'searchTopics.robots.served' | translate }}</summary><pre dir="ltr" tabindex="0" data-robots="served">{{ file.served }}</pre></details>
      } @else if (found.error(); as words) { <p class="field-error">{{ words }}</p> }
    </section>
  `,
  styles: `
    h2, p { margin: 0; }
    base-combo { max-inline-size: 26rem; }
    pre { margin: .75rem 0 0; }
  `,
})
export class RobotsFileComponent {
  private readonly seo = inject(SeoService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The host names the web pages are served on. */
  readonly hosts = input<readonly string[]>([]);
  protected readonly most = MOST;

  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  protected readonly sites = computed<ComboOption[]>(() => [...new Set([...this.hosts(), location.hostname])].map(host => ({ value: host, label: host })));
  protected readonly site = linkedSignal<string | null>(() => this.sites().at(0)?.value ?? null);
  protected readonly host = computed(() => { const host = this.site()?.trim().toLowerCase() ?? ''; return HOST.test(host) ? host : null; });

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => { const host = this.host(); return host ? { host, turn: this.turn() } : null; }, ({ host }) => this.seo.robots(host));
  protected readonly shown = computed(() => { const file = this.found.value(); return file && file.site_key === this.host() ? file : null; });
  private readonly stored = computed(() => this.shown()?.body ?? '');
  protected readonly body = linkedSignal(() => this.stored());
  protected readonly changed = computed(() => !!this.shown() && this.body().trimEnd() !== this.stored().trimEnd());

  constructor() { inject(UnsavedWork).watch(() => this.changed()); }

  protected choose(site: string | null): void {
    this.work.clear();
    this.site.set(site);
  }

  /** Asked first: search engines act on it at once. */
  protected async save(): Promise<void> {
    const [host, body] = [this.host(), this.body()];
    if (!host) return;
    const { added, removed } = lineChanges(this.stored(), body);
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('searchTopics.robots.ask', { site: host }), confirmText: this.lang.translate('searchTopics.save'),
      message: this.lang.translate('searchTopics.robots.askText', { added: this.format.number(added), removed: this.format.number(removed) }),
    });
    if (sure) await this.work.run(this.seo.saveRobots(host, body), this.lang.translate('searchTopics.robots.saved', { site: host }));
  }
}
