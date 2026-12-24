import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { SwitchOffComponent } from './switch-off.component';

/** One place where AI works (`runtime_switch::SurfaceSwitchView`). */
export interface AiPlace {
  surface: string;
  /** What this server's settings allow; only they can. */
  configured: boolean;
  /** `null` when nobody can say, which counts as off. */
  runtime_enabled: boolean | null;
  effective: boolean;
  reason: string | null;
  changed_by: string | null;
  changed_at: string | null;
}

const SWITCHES = '/api/v1/admin/ai/runtime-switch';

/** Where AI works: a switch for all of it, and one for each place. On again is never more than the server's settings allow. */
@Component({
  selector: 'xrm-ai-places',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, SwitchOffComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    <section class="card">
      <h2>{{ 'aiSwitches.places' | translate }}</h2>
      @if (found.value(); as view) {
        <ul class="row-list" data-places>
          @for (place of view.surfaces; track place.surface) {
            <li [attr.data-place]="place.surface">
              <div class="row-text">
                <strong>{{ name(place) }}</strong>
                <span class="row-note">{{ 'aiSwitches.placeText.' + place.surface | translate }}</span>
                @if (note(place); as text) { <span class="row-note" data-note>{{ text }}</span> }
              </div>
              <input type="checkbox" role="switch" [attr.aria-label]="name(place)" [checked]="place.effective" [disabled]="!place.configured || work.busy()" (change)="turn(place, $any($event.target))" />
            </li>
          }
        </ul>
      } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else { <base-message kind="loading" [rows]="6" /> }
    </section>
    @if (stopping(); as place) { <xrm-ai-switch-off [what]="name(place)" [busy]="work.busy()" (confirmed)="send(place, false, $event.reason)" (closed)="stopping.set(null)" /> }
  `,
})
export class AiPlacesComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly dialogs = inject(DialogService);

  private readonly count = signal(1);
  protected readonly found = answerTo(() => this.count(), () => this.sdk.get<{ surfaces: AiPlace[] }>(SWITCHES));
  protected readonly work = pageWork(() => this.reload());
  /** The place that is about to be switched off, until its reason is given. */
  protected readonly stopping = signal<AiPlace | null>(null);

  protected readonly name = (place: AiPlace) => this.say(`place.${place.surface}`);
  /** Why it does not work, or since when. */
  protected note(place: AiPlace): string {
    if (!place.configured) return this.say('notConfigured');
    if (place.runtime_enabled === null) return this.say('unknown');
    if (place.runtime_enabled) return '';
    const when = this.format.moment(place.changed_at);
    const off = place.changed_by ? this.say('offBy', { when, person: this.names.record(PERSON, place.changed_by) ?? '' }) : this.say('offAlone', { when });
    return place.reason ? `${off} ${this.say('offBecause', { reason: place.reason })}` : off;
  }

  protected reload(): void { this.count.update(count => count + 1); }

  /** The switch shows what the server says, not the click. */
  protected async turn(place: AiPlace, field: HTMLInputElement): Promise<void> {
    const on = field.checked;
    field.checked = !on;
    if (!on) return this.stopping.set(place);
    const what = this.name(place);
    if (await this.dialogs.confirm({ title: this.say('askOn', { what }), message: this.say('askOnText'), confirmText: this.say('turnOn') })) await this.send(place, true, null);
  }

  protected async send(place: AiPlace, enabled: boolean, reason: string | null): Promise<void> {
    await this.work.run(this.sdk.put(`${SWITCHES}/${encodeURIComponent(place.surface)}`, { body: { enabled, reason } }), this.say(enabled ? 'onNow' : 'offNow', { what: this.name(place) }));
    this.stopping.set(null);
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`aiSwitches.${key}`, values); }
}
