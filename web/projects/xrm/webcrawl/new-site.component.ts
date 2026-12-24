import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { SiteWords, WAYS, type Way, ofWay } from './site-words';
import { type CrawlStatus, type HowOften, type Site, SitesService } from './sites.service';

/** The host an address names, with or without `https://` in front. */
function hostOf(address: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`).hostname;
  } catch {
    return '';
  }
}

/** Adds a website: its address, what becomes of its pages, and how often it is read. */
@Component({
  selector: 'xrm-new-site',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-site" [open]="true" [heading]="'webcrawl.add' | translate" [lead]="'webcrawl.addLead' | translate" (closed)="closed.emit()">
      <form id="new-site" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'webcrawl.address' | translate }}</span>
          <input required maxlength="2000" dir="ltr" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://example.com" data-address [value]="address()" (input)="address.set($any($event.target).value)" />
          <span class="hint">{{ 'webcrawl.addressHint' | translate }}</span></label>
        <fieldset class="choice-cards"><legend>{{ 'webcrawl.wayAsk' | translate }}</legend>
          @for (one of ways; track one) {
            <label><input type="radio" name="way" [value]="one" [checked]="way() === one" (change)="way.set(one)" /><strong>{{ words.say('way.' + one) }}</strong><span class="hint">{{ words.say('wayHint.' + one) }}</span></label>
          }
        </fieldset>
        <label class="field"><span>{{ 'webcrawl.oftenAsk' | translate }}</span>
          <select data-often (change)="often.set($any($event.target).value)">
            @for (one of rhythms; track one) { <option [value]="one" [selected]="often() === one">{{ words.say('often.' + one) }}</option> }
          </select></label>
        <label class="field"><span>{{ 'webcrawl.levels' | translate }}</span>
          <input type="number" min="1" max="20" required data-levels [value]="levels()" (input)="levels.set($any($event.target).valueAsNumber)" />
          <span class="hint">{{ 'webcrawl.levelsHint' | translate: { n: format.number(limits().max_pages) } }}</span></label>
        @if (connects()) {
          <label class="checkbox-row"><input type="checkbox" data-own-network [checked]="ownNetwork()" (change)="ownNetwork.set($any($event.target).checked)" />
            <span>{{ 'webcrawl.ownNetwork' | translate }}<span class="hint">{{ 'webcrawl.ownNetworkHint' | translate }}</span></span></label>
        }
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-site" class="btn btn-primary" data-save [disabled]="busy() || !address().trim() || !(levels() >= 1)">{{ 'webcrawl.addAndRead' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewSiteComponent {
  private readonly service = inject(SitesService);
  protected readonly words = inject(SiteWords);
  protected readonly format = inject(LocalFormat);

  readonly limits = input.required<CrawlStatus>();
  /** May let a site into the own network. */
  readonly connects = input.required<boolean>();
  readonly saved = output<Site>();
  readonly closed = output();

  protected readonly ways = WAYS;
  protected readonly rhythms: readonly HowOften[] = ['manual', 'daily', 'weekly'];
  protected readonly address = signal('');
  protected readonly way = signal<Way>('choose');
  protected readonly often = signal<HowOften>('manual');
  protected readonly levels = linkedSignal(() => this.limits().max_depth);
  protected readonly ownNetwork = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async save(): Promise<void> {
    const address = this.address().trim();
    if (this.busy() || !address) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      this.saved.emit(await firstValueFrom(this.service.add(address, {
        ...ofWay(this.way()), schedule: this.often(), max_depth: this.levels(), ...(this.ownNetwork() && { allow_host: hostOf(address) }),
      })));
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }
}
