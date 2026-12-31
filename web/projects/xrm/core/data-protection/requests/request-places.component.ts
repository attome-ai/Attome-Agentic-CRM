import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, StatusComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { type DataRequestPage, type DataScope, DataRequestsService, type RequestKind, type SubjectPlace } from './data-requests.service';
import { RequestWords } from './request-words';

/** The accounts people sign in with, and the page that closes them: no erasure empties one. */
const ACCOUNTS: Partial<Record<string, string>> = { user_account: '/xrm/admin/security/users/list', webportal_user: '/xrm/admin/portals' };
/** What is answered from the chosen places; the rest by hand. */
const ANSWERS: Partial<Record<RequestKind, string>> = { access: 'copy', portability: 'file', erasure: 'erase', restriction: 'limit' };

interface Place extends SubjectPlace {
  key: string;
  /** Somebody added it; it was not found. */
  byYou: boolean;
  /** The page that closes this account, for a request that must not touch it. */
  account: string | null;
}

/** Where a person's data was found, and which of it an answer covers. */
@Component({
  selector: 'xrm-request-places',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, FieldPickerComponent, MessageComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe, TypePickerComponent],
  host: { class: 'page-stack' },
  template: `
    @let asked = request();
    <div class="section-header">
      <h2>{{ 'dataRequests.places' | translate }}</h2>
      @if (answers() && !waiting()) { <button type="button" class="btn btn-sm" data-add-place [attr.aria-expanded]="adding()" (click)="adding.set(!adding())">{{ 'dataRequests.addPlace' | translate }}</button> }
    </div>
    <p class="muted">{{ words.say('how.' + asked.request_type) }}</p>
    @if (erasing() && places().length) { <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'dataRequests.wholeRecords' | translate }}</p> }
    @if (adding()) {
      <form class="card field-stack" id="add-place" (submit)="$event.preventDefault(); add()">
        <div class="form-row-2">
          <div class="field"><label for="place-type">{{ 'dataRequests.type' | translate }}</label>
            <xrm-type-picker required inputId="place-type" testId="place-type" [value]="type()" (valueChange)="type.set($event); field.set(null); refused.set(null)" /></div>
          <div class="field"><label for="place-field">{{ 'dataRequests.field' | translate }}</label>
            <xrm-field-picker required inputId="place-field" testId="place-field" [entity]="type()" [types]="textOnly" [value]="field()" (valueChange)="field.set($event); refused.set(null)" /></div>
        </div>
        @if (refused(); as text) { <p class="notice" data-tone="danger" role="alert" data-refused><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        <div class="btn-row"><button type="submit" class="btn" data-add [disabled]="!type() || !field() || counting()">{{ 'dataRequests.addIt' | translate }}</button></div>
      </form>
    }
    <div class="card">
      @if (places().length) {
        <ul class="row-list" data-testid="request-places">
          @for (place of places(); track place.key; let at = $index) {
            @let free = !!answers() && !place.account;
            <li [attr.data-place]="place.key">
              @if (free) { <input type="checkbox" [id]="'place-' + at" [checked]="isTicked(place)" [disabled]="busy() || waiting()" (change)="tick(place.key)" /> }
              <div class="row-text">
                @if (free) { <label [attr.for]="'place-' + at">{{ types.label(place.entity_logicalname) }}</label> } @else { <strong>{{ types.label(place.entity_logicalname) }}</strong> }
                <span class="row-note">{{ fields.of(place.entity_logicalname, place.match_attribute) }} · {{ place.records ? words.count('records', place.records) : ('dataRequests.noRecords' | translate) }}@if (place.byYou) { · {{ 'dataRequests.byYou' | translate }} }</span>
                @if (place.record_ids.length) {
                  <span class="chip-list">
                    @for (id of place.record_ids; track id) { <xrm-record-name [entity]="place.entity_logicalname" [id]="id" link /> }
                    @if (place.records > place.record_ids.length) { <span class="muted">{{ words.count('more', place.records - place.record_ids.length) }}</span> }
                  </span>
                }
                @if (place.account; as address) {
                  <span class="row-note" data-account>{{ 'dataRequests.account' | translate }}@if (pageAt(address); as page) { &ngsp;<a [routerLink]="address | address">{{ 'dataRequests.closeIn' | translate: { page } }}</a> }</span>
                }
              </div>
              @if (place.held) { <base-status tone="warning" icon="las la-gavel" [label]="words.count('held', place.held)" /> }
            </li>
          }
        </ul>
      } @else {
        <base-message kind="empty" icon="las la-search" [heading]="'dataRequests.nothing' | translate" [text]="'dataRequests.nothingText' | translate: { reference: asked.subject_reference }" />
      }
    </div>
    @if (answers(); as answer) {
      @if (!waiting()) {
        <div class="btn-row">
          <button type="button" class="btn" [class.btn-primary]="!erasing()" [class.btn-danger-fill]="erasing()" data-answer [disabled]="busy() || (answer === 'limit' && !chosen().length)" (click)="answered.emit(chosen())">{{ words.say('do.' + answer) }}</button>
          <span class="hint">{{ words.say('always.' + answer) }}</span>
        </div>
      }
    }
  `,
})
export class RequestPlacesComponent {
  private readonly menu = inject(MenuService);
  private readonly service = inject(DataRequestsService);
  protected readonly types = inject(EntityNames);
  protected readonly fields = inject(FieldNames);
  protected readonly words = inject(RequestWords);

  readonly request = input.required<DataRequestPage>();
  readonly busy = input(false, { transform: booleanAttribute });
  /** The places the answer covers. */
  readonly answered = output<SubjectPlace[]>();

  protected readonly textOnly = ['text'];
  protected readonly answers = computed(() => ANSWERS[this.request().request_type] ?? null);
  protected readonly erasing = computed(() => this.request().request_type === 'erasure');
  /** An erasure somebody else has to approve first. */
  protected readonly waiting = computed(() => !!this.request().approval_request_id);

  /** The places a person added to those that were found. */
  private readonly added = linkedSignal<string, readonly SubjectPlace[]>({ source: () => this.request().id, computation: () => [] });
  protected readonly places = computed<Place[]>(() => {
    const found = this.request().places;
    const added = this.added().filter(one => !found.some(place => keyOf(place) === keyOf(one)));
    return [...found, ...added]
      .map((place, at) => ({ ...place, key: keyOf(place), byYou: at >= found.length, account: (this.erasing() && ACCOUNTS[place.entity_logicalname]) || null }));
  });

  /** A copy covers what was found; what an erasure empties is a decision for each place. */
  private readonly changed = linkedSignal<string, ReadonlySet<string>>({ source: () => this.request().id, computation: () => new Set() });
  protected readonly chosen = computed(() => this.places().filter(place => !place.account && this.isTicked(place)));

  protected readonly adding = signal(false);
  protected readonly type = signal<string | null>(null);
  protected readonly field = signal<string | null>(null);
  protected readonly counting = signal(false);
  /** Why nothing can be found in the place somebody named. */
  protected readonly refused = signal<string | null>(null);

  protected isTicked({ key }: Place): boolean { return this.erasing() === this.changed().has(key); }

  protected tick(key: string): void {
    this.changed.update(changed => { const next = new Set(changed); if (!next.delete(key)) next.add(key); return next; });
  }

  /** Adds a place with what it holds about the person, so that nobody answers for records they were not told of. */
  protected async add(): Promise<void> {
    const [entity_logicalname, match_attribute] = [this.type(), this.field()];
    if (this.counting() || !entity_logicalname || !match_attribute) return;
    const scope = { entity_logicalname, match_attribute };
    const key = keyOf(scope);
    if (!this.places().some(one => one.key === key)) {
      this.counting.set(true);
      this.refused.set(null);
      try {
        const place = await firstValueFrom(this.service.place(this.request().id, scope));
        this.added.update(added => [...added, place]);
      } catch (error) {
        this.refused.set(this.words.fault(error));
        return;
      } finally {
        this.counting.set(false);
      }
    }
    // Whoever names a place wants it covered, an erasure included.
    if (!this.chosen().some(one => one.key === key) && !(this.erasing() && ACCOUNTS[entity_logicalname])) this.tick(key);
    this.adding.set(false);
    this.type.set(null);
    this.field.set(null);
  }

  /** The name of the page at `address`, for whoever may open it. */
  protected pageAt(address: string): string | null {
    return this.menu.pages().find(page => page.route.split('?')[0] === address)?.name ?? null;
  }
}

function keyOf({ entity_logicalname, match_attribute }: DataScope): string { return `${entity_logicalname}.${match_attribute}`; }
