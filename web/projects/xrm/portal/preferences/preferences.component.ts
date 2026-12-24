import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent, stateText } from '@attome/base/ui';

/** One channel's state: `true` granted, `false` withdrawn, `null` never asked. */
export interface ChannelState {
  channel: string;
  granted: boolean | null;
}

/** One purpose and its channels (`GET /api/v1/consents/preferences`). */
export interface PurposePreferences {
  key: string;
  description: string | null;
  channels: ChannelState[];
}

export interface Preferences {
  purposes: PurposePreferences[];
}

/** One change sent on save. */
export interface PreferenceChange {
  purpose_key: string;
  channel: string;
  grant: boolean;
}

/** Channels with their own label; any other shows its code as words. */
const KNOWN_CHANNELS = new Set(['any', 'email', 'sms', 'whatsapp', 'phone', 'ads']);

const PATH = '/api/v1/consents/preferences';

/**
 * The changes between what the server holds and what the page shows: every
 * box whose state differs, a never-asked box counting as off. Pure.
 */
export function toggledPreferences(stored: Preferences, shown: Record<string, boolean>): PreferenceChange[] {
  return stored.purposes.flatMap(purpose => purpose.channels.flatMap(({ channel, granted }) => {
    const grant = shown[`${purpose.key}|${channel}`];
    return grant === undefined || grant === (granted === true) ? [] : [{ purpose_key: purpose.key, channel, grant }];
  }));
}

/**
 * E26-T2: the public preference page a contact reaches from the signed link
 * in an email (`/preferences?token=…`, E26-T1). It lists what they may be
 * contacted about and on which channels, and saves only what they changed.
 * No session: the token is the authority, and an expired or altered one
 * shows a message rather than anyone's data.
 */
@Component({
  selector: 'xrm-portal-preferences',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, TranslatePipe],
  template: `
    <base-public-page>
      @if (over()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'consentPreferences.over' | translate" [text]="'consentPreferences.overText' | translate" data-testid="pref-invalid" />
      } @else if (stored(); as held) {
        <h1 class="page-title">{{ 'consentPreferences.title' | translate }}</h1>
        <p class="page-lead">{{ 'consentPreferences.intro' | translate }}</p>
        @if (held.purposes.length) {
          <form class="public-form" (submit)="$event.preventDefault(); save()">
            @for (purpose of held.purposes; track purpose.key) {
              <fieldset data-testid="pref-purpose">
                <legend dir="auto">{{ purpose.description || words(purpose.key) }}</legend>
                @for (each of purpose.channels; track each.channel) {
                  <label class="checkbox-row">
                    <input type="checkbox" [checked]="isOn(purpose.key, each.channel)" [attr.data-testid]="'pref-' + purpose.key + '-' + each.channel"
                           (change)="set(purpose.key, each.channel, $any($event.target).checked)" />
                    {{ channelLabel(each.channel) }}
                  </label>
                }
              </fieldset>
            }
            @if (failed()) {
              <p class="notice" data-tone="danger" role="alert" data-testid="pref-failed"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'consentPreferences.failed' | translate }}</p>
            } @else if (saved()) {
              <p class="notice" data-tone="good" role="status" data-testid="pref-saved"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'consentPreferences.saved' | translate }}</p>
            }
            <button type="submit" class="btn-primary" data-testid="pref-save" [disabled]="saving() || !changes().length">
              {{ (saving() ? 'consentPreferences.saving' : 'consentPreferences.save') | translate }}
            </button>
            @if (anyOn()) {
              <button type="button" class="btn" data-testid="pref-none" [disabled]="saving()" (click)="none()">{{ 'consentPreferences.none' | translate }}</button>
            }
          </form>
        } @else {
          <base-message kind="empty" [heading]="'consentPreferences.empty' | translate" [text]="'consentPreferences.emptyText' | translate" data-testid="pref-empty" />
        }
      } @else if (failed()) {
        <base-message kind="error" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
})
export class PreferencesComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** The link's signed token, from the address. */
  readonly token = input<string>();

  /** What the server holds. */
  readonly stored = signal<Preferences | null>(null);
  /** What each box shows, by `purpose|channel`. */
  private readonly shown = signal<Record<string, boolean>>({});
  /** The link is no longer good, or never was. */
  readonly over = signal(false);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly failed = signal(false);

  readonly changes = computed(() => toggledPreferences(this.stored() ?? { purposes: [] }, this.shown()));
  protected readonly anyOn = computed(() => Object.values(this.shown()).some(on => on));

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const token = this.token();
    if (!token) {
      this.over.set(true);
      return;
    }
    this.failed.set(false);
    this.sdk.get<Preferences>(PATH, { query: { token } }).subscribe({
      next: held => this.hold(held),
      error: (e: ApiError) => this.refused(e),
    });
  }

  isOn(purpose: string, channel: string): boolean {
    return this.shown()[`${purpose}|${channel}`] === true;
  }

  set(purpose: string, channel: string, on: boolean): void {
    this.shown.update(shown => ({ ...shown, [`${purpose}|${channel}`]: on }));
    this.saved.set(false);
  }

  /** Everything off, saved at once: what somebody who wants no more of it came for. */
  none(): void {
    this.shown.update(shown => Object.fromEntries(Object.keys(shown).map(key => [key, false])));
    this.save();
  }

  protected channelLabel(channel: string): string {
    return KNOWN_CHANNELS.has(channel) ? this.lang.translate(`consentPreferences.channel.${channel}`) : this.words(channel);
  }

  protected words(code: string): string {
    return stateText(this.lang, code);
  }

  save(): void {
    const changes = this.changes();
    if (!changes.length || this.saving()) return;
    this.saving.set(true);
    this.failed.set(false);
    this.sdk.post<Preferences>(PATH, { body: { token: this.token(), changes } }).subscribe({
      next: held => {
        this.saving.set(false);
        this.hold(held);
        this.saved.set(true);
      },
      error: (e: ApiError) => {
        this.saving.set(false);
        this.refused(e);
      },
    });
  }

  private hold(held: Preferences): void {
    this.shown.set(Object.fromEntries(held.purposes.flatMap(purpose =>
      purpose.channels.map(({ channel, granted }) => [`${purpose.key}|${channel}`, granted === true]))));
    this.stored.set(held);
  }

  private refused(e: ApiError): void {
    if (e.status === 404 || e.status === 422) this.over.set(true);
    else this.failed.set(true);
  }
}
