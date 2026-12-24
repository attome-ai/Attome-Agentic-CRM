import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { type FeatureFlagPolicy, type FeatureFlagView, FeatureFlagsService, appName, settingName } from '@attome/xrm/core/admin/data';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

/** Who gets a feature besides the people named one by one. */
export type Reach = 'nobody' | 'share' | 'everyone';

/** What a feature's rule says right now: a planned change whose time has come counts instead of what was saved. */
export function inForce(policy: Partial<FeatureFlagPolicy>, now = Date.now()): { reach: Reach; share: number } {
  const past = (policy.schedule ?? []).filter(change => Date.parse(change.at) <= now).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const { deployment, percentage } = past.at(0) ?? policy;
  const share = Math.min(percentage ?? 100, 100);
  return { reach: !deployment || !share ? 'nobody' : share < 100 ? 'share' : 'everyone', share };
}

/** `policy` with a new answer to "who gets it". Planned changes that are over go, or they would win over the new answer; the ones ahead stay. */
export function withReach(policy: FeatureFlagPolicy, reach: Reach, share: number, now = Date.now()): FeatureFlagPolicy {
  return {
    ...policy, deployment: reach !== 'nobody', percentage: reach === 'share' ? share : null,
    ...(policy.schedule ? { schedule: policy.schedule.filter(change => Date.parse(change.at) > now) } : {}),
  };
}

const named = (people: Record<string, boolean>, gets: boolean): string[] => Object.keys(people).filter(id => people[id] === gets);

/**
 * M95/D-430, T6-T1: the newer parts of Attome, each with a switch, a share of
 * the people it is for, and people who have it before the others. What the
 * page has no field for (rules for teams, units and privileges, an owner, an
 * end date, planned changes) is said and kept. A feature never shows more
 * than its module allows; the server sees to that.
 */
@Component({
  selector: 'xrm-feature-flags-admin',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, ModalComponent, PageHeaderComponent, PeoplePickerComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'featureFlags.title' | translate" [lead]="'featureFlags.lead' | translate" />
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table rowKey="key" testId="features" sort="module" [columns]="columns()" [rows]="features()" [error]="answer.error()"
                       [label]="'featureFlags.title' | translate" [emptyHeading]="'featureFlags.none' | translate" (retry)="reload()">
        <ng-template [baseCell]="features()" column="who" let-row>
          <button type="button" class="btn-link" [attr.data-who]="row.key" (click)="begin(row)">{{ who(row) }}</button>
        </ng-template>
        <ng-template [baseCell]="features()" column="on" let-row>
          <input type="checkbox" role="switch" [attr.data-switch]="row.key" [attr.aria-label]="nameOf(row.key)" [checked]="isOn(row)" [disabled]="busy()"
                 (change)="turn(row, $any($event.target))" />
        </ng-template>
      </base-data-table>

      <base-modal testId="who-gets-it" [open]="asked() !== null" [heading]="nameOf(asked()?.key ?? '')" [lead]="about(asked())" (closed)="asked.set(null)">
        @if (asked(); as feature) {
          <form id="who-gets-it" class="field-stack" (submit)="$event.preventDefault(); save(feature)">
            <fieldset class="choice-cards">
              <legend class="visually-hidden">{{ 'featureFlags.who' | translate }}</legend>
              @for (one of reaches; track one) {
                <label><input type="radio" name="reach" [value]="one" [checked]="reach() === one" (change)="reach.set(one)" />
                  <span>{{ 'featureFlags.reach.' + one | translate }}</span><span class="hint">{{ 'featureFlags.reachHint.' + one | translate }}</span></label>
              }
            </fieldset>
            @if (reach() === 'share') {
              <label class="field"><span>{{ 'featureFlags.share' | translate }}</span>
                <input type="number" min="1" max="99" required data-testid="share" [value]="share()" (input)="share.set($any($event.target).valueAsNumber)" />
                <span class="hint">{{ 'featureFlags.shareHint' | translate }}</span></label>
            }
            <div class="field"><label for="feature-people">{{ 'featureFlags.people' | translate }}</label>
              <xrm-people-picker inputId="feature-people" [(ids)]="people" />
              <span class="hint">{{ 'featureFlags.peopleHint' | translate }}</span></div>
            @for (note of notes(feature); track note) { <p class="muted">{{ note }}</p> }
          </form>
        }
        @if (refused(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="asked.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="who-gets-it" class="btn btn-primary" data-testid="save-who" [disabled]="busy()">{{ 'featureFlags.save' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class FeatureFlagsAdminComponent {
  private readonly service = inject(FeatureFlagsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  private readonly round = signal(0);
  protected readonly answer = answerTo(() => this.round() + 1, () => this.service.listAdmin());
  protected readonly features = computed(() => this.answer.value()?.items);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly reaches: readonly Reach[] = ['everyone', 'share', 'nobody'];
  /** The feature whose people are being chosen, and the choice so far. */
  protected readonly asked = signal<FeatureFlagView | null>(null);
  protected readonly reach = signal<Reach>('nobody');
  protected readonly share = signal(10);
  protected readonly people = signal<readonly string[]>([]);
  protected readonly refused = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<FeatureFlagView>[]>(() => {
    const say = (key: string): string => this.lang.translate(`featureFlags.${key}`);
    return [
      { key: 'feature', label: say('feature'), value: row => this.nameOf(row.key), note: row => this.about(row) },
      { key: 'module', label: say('module'), value: row => appName(row.module, this.lang), choose: say('anyModule') },
      { key: 'who', label: say('who'), value: row => this.who(row), note: row => this.waits(row) },
      { key: 'on', label: say('on'), kind: 'yes-no', value: row => this.isOn(row), choose: say('onAndOff') },
    ];
  });

  protected reload(): void { this.round.update(round => round + 1); }

  protected nameOf(key: string): string { return settingName(`feature.${key}`, this.lang.current()); }

  /** What it does, in plain words; one Attome has no words for speaks for itself. */
  protected about(feature: FeatureFlagView | null): string {
    if (!feature) return '';
    const key = `featureFlags.about.${feature.key}`;
    const words = this.lang.translate(key);
    return words === key ? feature.description : words;
  }

  protected isOn(feature: FeatureFlagView): boolean { return inForce(feature.policy).reach !== 'nobody'; }

  /** "Everyone", "10% of people and 2 chosen", "2 chosen people", "Nobody". */
  protected who({ policy }: FeatureFlagView): string {
    const { reach, share } = inForce(policy);
    const chosen = reach === 'everyone' ? 0 : named(policy.user_overrides, true).length;
    const count = { count: chosen, n: this.format.number(chosen), share: this.format.percent(share / 100) };
    if (chosen) return this.lang.translate(reach === 'share' ? 'featureFlags.shareAnd' : 'featureFlags.onlyChosen', count);
    return this.lang.translate(`featureFlags.has.${reach}`, count);
  }

  /** What still keeps a feature that is on from working. */
  private waits(feature: FeatureFlagView): string | null {
    const missing = this.missing(feature);
    const given = this.isOn(feature) || named(feature.policy.user_overrides, true).length > 0;
    return given && missing.length ? this.lang.translate('featureFlags.waits', { names: this.list(missing) }) : null;
  }

  private list(features: readonly FeatureFlagView[]): string { return this.format.list(features.map(one => this.nameOf(one.key))); }

  /** The features this one builds on that are off, the ones they build on first. */
  private missing(feature: FeatureFlagView): FeatureFlagView[] {
    const all = this.features() ?? [];
    const found = new Set<FeatureFlagView>();
    const look = (one: FeatureFlagView): void => {
      for (const needed of all.filter(other => one.requires.includes(other.key))) {
        look(needed);
        if (!this.isOn(needed)) found.add(needed);
      }
    };
    look(feature);
    return [...found];
  }

  /** The features that are on and stop working without this one. */
  private leaning(feature: FeatureFlagView): FeatureFlagView[] {
    return (this.features() ?? []).filter(one => one !== feature && this.isOn(one) && one.requires.includes(feature.key));
  }

  protected async turn(feature: FeatureFlagView, field: HTMLInputElement): Promise<void> {
    const on = field.checked;
    // The switch follows what is saved, not the click.
    field.checked = !on;
    await this.write(feature, withReach(feature.policy, on ? 'everyone' : 'nobody', 100), this.failed);
  }

  protected begin(feature: FeatureFlagView): void {
    const { reach, share } = inForce(feature.policy);
    this.reach.set(reach);
    this.share.set(reach === 'share' ? share : 10);
    this.people.set(named(feature.policy.user_overrides, true));
    this.refused.set(null);
    this.asked.set(feature);
  }

  protected async save(feature: FeatureFlagView): Promise<void> {
    const kept = Object.fromEntries(named(feature.policy.user_overrides, false).map(id => [id, false]));
    const user_overrides = { ...kept, ...Object.fromEntries(this.people().map(id => [id, true])) };
    if (await this.write(feature, { ...withReach(feature.policy, this.reach(), this.share()), user_overrides }, this.refused)) this.asked.set(null);
  }

  /** The rules only a program can write: they are named, so nobody wonders about them. */
  protected notes({ policy }: FeatureFlagView): string[] {
    const say = (key: string, values?: Record<string, unknown>): string => this.lang.translate(`featureFlags.${key}`, values);
    const never = named(policy.user_overrides, false).length;
    const groups = [policy.team_overrides, policy.unit_overrides, policy.role_overrides].some(rule => Object.keys(rule ?? {}).length);
    const next = (policy.schedule ?? []).filter(change => Date.parse(change.at) > Date.now()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(0);
    return [
      ...(never ? [say('never', { count: never, n: this.format.number(never) })] : []),
      ...(groups ? [say('groups')] : []),
      ...(next ? [say('planned', { when: this.format.moment(next.at), what: say(`has.${inForce(next).reach}`, { share: this.format.percent((next.percentage ?? 100) / 100) }) })] : []),
      ...(policy.expires_on ? [say('ends', { day: this.format.day(policy.expires_on) })] : []),
    ];
  }

  private async write(feature: FeatureFlagView, policy: FeatureFlagPolicy, fault: { set(text: string | null): void }): Promise<boolean> {
    const missing = policy.deployment ? this.missing(feature) : [];
    const leaning = policy.deployment || !this.isOn(feature) ? [] : this.leaning(feature);
    const say = (key: string, others: readonly FeatureFlagView[]): string =>
      this.lang.translate(`featureFlags.${key}`, { name: this.nameOf(feature.key), names: this.list(others), count: others.length });
    fault.set(null);
    this.done.set(null);
    if (missing.length && !await this.dialogs.confirm({ title: say('needsTitle', missing), message: say('needsText', missing), confirmText: say('needsGo', missing) })) return false;
    if (leaning.length && !await this.dialogs.confirm({ title: say('stopTitle', leaning), message: say('stopText', leaning), confirmText: say('stopGo', leaning) })) return false;
    this.busy.set(true);
    try {
      // One after the other: the server takes a feature only when what it builds on is on.
      for (const needed of missing) await firstValueFrom(this.service.putAdmin(needed.key, withReach(needed.policy, 'everyone', 100)));
      await firstValueFrom(this.service.putAdmin(feature.key, policy));
      this.done.set(say('saved', []));
      return true;
    } catch (error) {
      fault.set(this.lang.errorText(error as ApiError));
      return false;
    } finally {
      this.busy.set(false);
      this.reload();
      // What is on screen elsewhere follows at once.
      this.service.refresh().subscribe({ error: () => undefined });
    }
  }
}
