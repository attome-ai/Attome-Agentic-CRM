import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { type ApiComponents, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { AnyRecordPickerComponent, RecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, forkJoin, map, of, switchMap } from 'rxjs';

type Share = ApiComponents['schemas']['RecordShare'];
type Explained = ApiComponents['schemas']['AccessExplanation'];
type Reason = ApiComponents['schemas']['AccessSource'];
type Stored = ApiComponents['schemas']['EntityRecordResponse'];

/** Somebody the record is shared with: one line, however many shares the server keeps for them. */
interface Sharer extends RecordRef {
  /** An administrator shut them out. */
  shutOut: boolean;
  /** What they may do, and since when. */
  text: string;
  /** The shares that can be ended here; an administrator's "no" and the creator's own stay. */
  ends: string[];
}

const TEAM = 'team';
/** What a share can give, the least first. */
const LEVELS = ['view', 'action'] as const;
const ACTIONS = ['read', 'update', 'delete'] as const;

/** The share a record's creator was given with it. */
const creators = (share: Share): boolean => share.principal_type === 'user' && share.granted_by === share.principal_id;

/** Whether a source speaks for the person: the right and "nobody shut them out" do unless they refuse, any other only when it gives. */
function speaksFor({ source, effect }: Reason): boolean {
  return ['privilege', 'deny'].includes(source) ? effect !== 'denies' : effect === 'grants';
}

/**
 * A record's Sharing tab (Q14-T6): who owns it, whom it is shared with and what
 * they may do, and sharing it with one more. Whoever looks after security can
 * also ask what one person may do with it, and why. The server decides every
 * answer, and nobody can give more than they have themselves.
 */
@Component({
  selector: 'xrm-sharing-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnyRecordPickerComponent, MessageComponent, OutcomeComponent, RecordNameComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? ('sharingPanel.forbidden' | translate) : asked.error()" (retry)="again()" />
    } @else if (record(); as now) {
      <section class="card" aria-labelledby="sharing-who">
        <h3 id="sharing-who">{{ 'sharingPanel.shares' | translate }}</h3>
        <p class="hint">{{ now.unit ? ('sharingPanel.leadUnit' | translate: { unit: now.unit }) : ('sharingPanel.lead' | translate) }}</p>
        <form class="filter-bar" (submit)="$event.preventDefault(); share()">
          <xrm-any-record-picker class="search" testId="share-with" [among]="principals" [(value)]="chosen" [label]="'sharingPanel.with' | translate" [placeholder]="'sharingPanel.with' | translate" />
          <select data-level [attr.aria-label]="'sharingPanel.may' | translate" (change)="level.set($any($event.target).value)">
            @for (one of levels; track one) { <option [value]="one" [selected]="one === level()">{{ 'sharingPanel.capability.' + one | translate }}</option> }
          </select>
          <button type="submit" class="btn btn-primary" data-share [disabled]="work.busy() || !chosen()">{{ 'sharingPanel.share' | translate }}</button>
        </form>
        <base-outcome [work]="work" />
        <ul class="row-list">
          @if (now.owner; as owner) {
            <li data-owner><xrm-record-name class="row-text" avatar [entity]="owner.entity" [id]="owner.id" /><span class="muted">{{ 'sharingPanel.owner' | translate }}</span></li>
          }
          @for (one of now.sharers; track one.id) {
            <li [attr.data-sharer]="one.id">
              <div class="row-text"><xrm-record-name avatar [entity]="one.entity" [id]="one.id" /></div>
              @if (one.shutOut) { <span class="chip" data-tone="danger"><i class="las la-ban" aria-hidden="true"></i>{{ one.text }}</span> }
              @else { <span class="muted">{{ one.text }}</span> }
              @if (one.ends.length) {
                <button type="button" class="icon-btn" data-end [disabled]="work.busy()" (click)="end(one)"
                        [title]="'sharingPanel.remove' | translate: { name: nameOf(one) }" [attr.aria-label]="'sharingPanel.remove' | translate: { name: nameOf(one) }"><i class="las la-times" aria-hidden="true"></i></button>
              }
            </li>
          } @empty { <li class="muted" data-nobody>{{ 'sharingPanel.noShares' | translate }}</li> }
        </ul>
      </section>
      @if (access.hasPrivilege('admin.security')) {
        <section class="card" aria-labelledby="sharing-why">
          <h3 id="sharing-why">{{ 'sharingPanel.explain' | translate }}</h3>
          <div class="filter-bar">
            <xrm-record-picker class="search" testId="explain-person" [(value)]="person" [label]="'sharingPanel.person' | translate" />
            <select data-action [attr.aria-label]="'sharingPanel.operation' | translate" (change)="action.set($any($event.target).value)">
              @for (one of actions; track one) { <option [value]="one" [selected]="one === action()">{{ 'sharingPanel.action.' + one | translate }}</option> }
            </select>
          </div>
          @if (why.error(); as text) {
            <base-message kind="error" [text]="text" (retry)="again()" />
          } @else if (verdict(); as answer) {
            <p class="notice" role="status" data-verdict [attr.data-tone]="answer.allowed ? 'good' : 'warning'">
              <i [class]="answer.allowed ? 'las la-check-circle' : 'las la-ban'" aria-hidden="true"></i><span>{{ answer.text }}</span></p>
            <details>
              <summary>{{ 'sharingPanel.looked' | translate }}</summary>
              <ul class="row-list">
                @for (one of answer.reasons; track one.source) {
                  <li [attr.data-source]="one.source"><i [class]="one.icon" aria-hidden="true"></i><span class="row-text">{{ one.text }}</span>
                    @if (one.winning) { <span class="badge" [attr.data-tone]="answer.allowed ? 'good' : 'danger'">{{ 'sharingPanel.deciding' | translate }}</span> }</li>
                }
              </ul>
            </details>
          } @else if (person()) { <base-message kind="loading" [rows]="1" /> }
        </section>
      }
    } @else { <base-message kind="loading" [rows]="3" /> }
  `,
})
export class SharingPanelComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  protected readonly access = inject(AccessService);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  protected readonly principals = [PERSON, TEAM];
  protected readonly levels = LEVELS;
  protected readonly actions = ACTIONS;

  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.again());
  private readonly path = computed(() => `/api/v1/${this.entityName()}/${this.recordId()}`);

  protected readonly asked = answerTo(
    () => ({ path: this.path(), turn: this.turn() }),
    ({ path }) => forkJoin({ path: of(path), stored: this.sdk.get<Stored>(path), shares: this.sdk.getAllPages<Share>(`${path}/shares`) }),
  );
  /** Who has this record; nothing while the answer is still another's. */
  protected readonly record = computed(() => {
    const answer = this.asked.value();
    if (answer?.path !== this.path()) return null;
    const { owner_ref: owner, owner_type: kind, organization_ref: unit } = answer.stored.data as Record<string, unknown>;
    return {
      owner: typeof owner === 'string' && owner ? { entity: kind === 1 ? TEAM : PERSON, id: owner } : null,
      // The id of only zeros is the whole company, which has no name of its own.
      unit: typeof unit === 'string' && !/^[0-]+$/.test(unit) ? this.names.record('organization', unit) : null,
      // Whoever owns it is on the list already.
      sharers: this.sharers(answer.shares).filter(one => one.id !== owner || one.shutOut),
    };
  });

  protected readonly chosen = signal<RecordRef | null>(null);
  protected readonly level = signal<string>('view');

  protected readonly person = signal<string | null>(null);
  protected readonly action = signal<string>('read');
  protected readonly why = answerTo(
    () => {
      const user = this.person();
      return user ? { path: this.path(), user, action: this.action(), turn: this.turn() } : null;
    },
    ({ path, user, action }) => this.sdk.get<Explained>(`${path}/access/explain`, { query: { user, action } }).pipe(map(found => ({ ...found, path }))),
  );
  protected readonly verdict = computed(() => {
    const found = this.why.value();
    const [user, action] = [this.person(), this.action()];
    if (!user || found?.path !== this.path() || found.user_id !== user || found.action !== action) return null;
    const reasons = found.sources.map(reason => ({
      source: reason.source, winning: reason.winning,
      text: this.lang.translate(`sharingPanel.${speaksFor(reason) ? 'yes' : 'no'}.${reason.source}`),
      icon: reason.effect === 'denies' ? 'las la-ban' : speaksFor(reason) ? 'las la-check' : 'las la-minus',
    }));
    const verdict = this.lang.translate(`sharingPanel.${found.allowed ? 'can' : 'cannot'}.${action}`, { name: this.nameOf({ entity: PERSON, id: user }) });
    return { allowed: found.allowed, reasons, text: `${verdict} ${reasons.find(reason => reason.winning)?.text ?? this.lang.translate('sharingPanel.nothing')}` };
  });

  constructor() {
    this.access.ready().subscribe();
    // Another record starts without what was chosen and said for the last one.
    effect(() => {
      this.path();
      untracked(() => {
        this.chosen.set(null);
        this.person.set(null);
        this.work.clear();
      });
    });
  }

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected nameOf({ entity, id }: RecordRef): string {
    return this.names.record(entity, id) || this.lang.translate(entity === PERSON ? 'names.person' : 'names.record');
  }

  protected share(): void {
    const [who, capability] = [this.chosen(), this.level()];
    if (!who) return;
    const path = `${this.path()}/shares`;
    const body = { capability, user_id: who.entity === PERSON ? who.id : null, team_id: who.entity === TEAM ? who.id : null };
    // Somebody has one level: what they had before ends once they have the new one.
    const before = this.record()?.sharers.find(one => one.id === who.id)?.ends ?? [];
    void this.work.run(
      this.sdk.post<Share>(path, { body }).pipe(switchMap(share => this.ended(before.filter(id => id !== share.id)))),
      this.lang.translate('sharingPanel.shared', { name: this.nameOf(who) }),
    ).then(done => { if (done) this.chosen.set(null); });
  }

  protected end(who: Sharer): void {
    void this.work.run(this.ended(who.ends), this.lang.translate('sharingPanel.ended', { name: this.nameOf(who) }));
  }

  private ended(shares: readonly string[]): Observable<unknown> {
    return shares.length ? forkJoin(shares.map(id => this.sdk.delete<void>(`${this.path()}/shares/${id}`).pipe(map(() => true)))) : of(true);
  }

  /** One line for each person and team: an administrator's "no" counts most, else the most they were given. */
  private sharers(shares: readonly Share[]): Sharer[] {
    const byWho = new Map<string, Share[]>();
    for (const share of shares) byWho.set(share.principal_id, [...(byWho.get(share.principal_id) ?? []), share]);
    return [...byWho.values()].map(theirs => {
      const most = theirs.find(share => share.capability === 'deny') ?? theirs.find(share => share.capability === 'action') ?? theirs[0];
      const shutOut = most.capability === 'deny';
      return {
        entity: most.principal_type === 'team' ? TEAM : PERSON, id: most.principal_id, shutOut,
        text: !shutOut && creators(most) ? this.lang.translate('sharingPanel.made')
          : this.lang.translate('sharingPanel.since', { may: this.lang.translate(`sharingPanel.capability.${most.capability}`), day: this.format.day(most.granted_at) }),
        ends: theirs.filter(share => share.capability !== 'deny' && !creators(share)).map(share => share.id),
      };
    });
  }
}
