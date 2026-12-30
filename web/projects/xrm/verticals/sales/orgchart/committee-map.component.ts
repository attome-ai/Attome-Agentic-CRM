import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { type DealContact, type DealMap, OrgChartService, type OrgNode } from './orgchart.service';
import { influenceLines, layoutChart } from './people-chart';

/** The height of a card with roles, an attitude and an influence. */
const TALL = 112;

/** Somebody on the deal, with every part they play in it. */
interface Member extends DealContact { roles: string[] }

/**
 * Who to draw: everybody on the deal, under those of the account they report
 * to. Somebody on the deal who is not on the account's chart stands alone. Pure.
 */
export function committeeRoots(map: DealMap): OrgNode[] {
  const wanted = new Set(map.contacts.map(one => one.contact_id));
  const drawn = new Set<string>();
  const keep = (person: OrgNode): OrgNode[] => {
    const children = person.children.flatMap(keep);
    if (!children.length && !wanted.has(person.id)) return [];
    drawn.add(person.id);
    return [{ ...person, children, collapsed_children: null }];
  };
  const roots = [...(map.chart?.roots ?? []), ...(map.chart?.unplaced ?? [])].flatMap(keep);
  for (const one of map.contacts) {
    if (drawn.has(one.contact_id)) continue;
    drawn.add(one.contact_id);
    roots.push({ id: one.contact_id, full_name: one.full_name, is_former_employee: false, children: [] });
  }
  return roots;
}

/**
 * The buying committee of a deal: its people with the part each plays, whom
 * they report to, who influences whom, and beside it what is missing, with a
 * way to fill it. Dragging the arrow of one card onto another records that
 * the first influences the second; pressing the arrow and then the other card
 * does the same. How much influence people have and what they think of the
 * deal comes only to those who may know: the server leaves it out for anyone
 * else, and nothing stands in its place.
 */
@Component({
  selector: 'xrm-sales-committee-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack', '(keydown.escape)': 'picked.set(null)' },
  template: `
    <base-page-header [heading]="'salesCommittee.title' | translate" [lead]="'salesCommittee.lead' | translate" [crumb]="deal()" [crumbLink]="back()">
      @if (mayAdd()) {
        <a class="btn btn-primary" [routerLink]="role" [queryParams]="{ opportunity_ref: id() }" data-testid="add-person"><i class="las la-user-plus" aria-hidden="true"></i>{{ 'salesCommittee.add' | translate }}</a>
      }
    </base-page-header>
    @if (refused(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (picked(); as who) {
      <div class="notice" role="status" data-testid="picking">
        <i class="las la-hand-pointer" aria-hidden="true"></i><p>{{ 'salesCommittee.choose' | translate: { name: nameOf(who) } }}</p>
        <button type="button" class="btn-sm" data-testid="stop" (click)="picked.set(null)">{{ 'xrmForm.cancel' | translate }}</button>
      </div>
    } @else if (made(); as link) {
      <div class="notice" data-tone="good" role="status" data-testid="linked">
        <i class="las la-check-circle" aria-hidden="true"></i><p>{{ link.text }}</p>
        <button type="button" class="btn-sm" data-testid="undo" (click)="takeBack(link.id)">{{ 'salesCommittee.undo' | translate }}</button>
      </div>
    }
    @if (found.value(); as map) {
      <div class="with-aside">
        <div>
          @if (layout().cards.length) {
            <div class="card canvas" [attr.aria-busy]="found.loading()">
              <!-- The layout mirrors x itself, so the drawing plane is always left to right. -->
              <div class="plane" dir="ltr" [style.--plane-w]="layout().width + 'px'" [style.--plane-h]="layout().height + 'px'" [style.--person-h]="layout().tall + 'px'">
                <svg class="lines" [attr.viewBox]="'0 0 ' + layout().width + ' ' + layout().height" aria-hidden="true">
                  <defs><marker id="influence-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="head" d="M0,1 L9,5 L0,9 z" /></marker></defs>
                  @for (line of layout().connectors; track line.from + line.to) { <path class="line" [attr.d]="line.path" /> }
                  @for (line of lines(); track line.from + line.to) { <path class="influence" data-testid="influence" marker-end="url(#influence-arrow)" [attr.d]="line.path" /> }
                </svg>
                @for (card of layout().cards; track card.node.id) {
                  <div class="placed" [style.--at-x]="card.x + 'px'" [style.--at-y]="card.y + 'px'">
                    <article class="person" data-testid="person" [attr.data-id]="card.node.id" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" [class.gone]="card.node.is_former_employee" [class.on-deal]="!!member(card.node.id)"
                             (dragover)="$event.preventDefault()" (drop)="dropOn($event, card.node.id)">
                      <a class="cell-link" [routerLink]="contact" [queryParams]="{ id: card.node.id }" dir="auto">{{ card.node.full_name || ('names.unnamed' | translate) }}</a>
                      @if (card.node.job_title; as title) { <span class="muted" dir="auto">{{ title }}</span> }
                      @if (card.lead; as lead) { <span class="sr-only">{{ 'salesOrgChart.under' | translate: { name: lead.full_name || ('names.unnamed' | translate) } }}</span> }
                      @if (member(card.node.id); as one) {
                        <span class="badges">
                          @if (one.is_primary) { <span class="badge" data-tone="accent" data-part="main">{{ 'salesCommittee.main' | translate }}</span> }
                          @for (part of one.roles; track part) { <span class="badge" data-part="role">{{ label('roles', part) }}</span> }
                          @if (one.attitude; as is) { <span class="badge" data-part="attitude" [attr.data-tone]="tone(is)">{{ label('attitudes', is) }}</span> }
                        </span>
                        @if (one.influence; as is) { <span class="muted" data-part="influence">{{ label('influence', is) }}</span> }
                        @if (mayTake(card.node.id)) {
                          <button type="button" class="take" data-testid="take" [attr.aria-label]="nameOf(card.node.id)" (click)="link(picked(), card.node.id)"></button>
                        } @else if (mayLink() && (!picked() || picked() === card.node.id)) {
                          <button type="button" class="icon-btn pick" draggable="true" data-testid="pick" [attr.aria-pressed]="picked() === card.node.id" [title]="'salesCommittee.linkFrom' | translate"
                                  [attr.aria-label]="'salesCommittee.linkOf' | translate: { name: nameOf(card.node.id) }" (dragstart)="dragged = card.node.id" (click)="picked.set(picked() ? null : card.node.id)"><i class="las la-share" aria-hidden="true"></i></button>
                        }
                      }
                    </article>
                  </div>
                }
              </div>
            </div>
          } @else {
            <base-message kind="empty" icon="las la-users" [heading]="'salesCommittee.empty' | translate" [text]="'salesCommittee.emptyText' | translate" />
          }
        </div>
        <aside><section class="card">
          <h2>{{ 'salesCommittee.gaps' | translate }}</h2>
          @if (map.gaps.length) {
            <ul class="row-list" data-testid="gaps">
              @for (gap of map.gaps; track $index) {
                <li>
                  @if (gap.kind === 'missing_role') {
                    <span class="row-text">{{ 'salesCommittee.missingRole' | translate: { role: label('roles', gap.role ?? '') } }}</span>
                    @if (mayAdd()) { <a class="btn-sm" [routerLink]="role" [queryParams]="{ opportunity_ref: id(), role: gap.role }" data-testid="fill">{{ 'salesCommittee.addRole' | translate }}</a> }
                  } @else { <span class="row-text">{{ 'salesCommittee.unmet' | translate: { name: nameOf(gap.contact_id) } }}</span> }
                </li>
              }
            </ul>
          } @else { <p class="muted" data-testid="no-gaps">{{ (map.required_roles.length ? 'salesCommittee.noGaps' : 'salesCommittee.noRules') | translate }}</p> }
          @if (layout().cards.length) { <p class="hint">{{ 'salesCommittee.legend' | translate }}</p> }
        </section></aside>
      </div>
    } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else { <base-message kind="loading" /> }
  `,
  styleUrl: './people-chart.css',
  styles: `
    .person:not(.on-deal) { border-style: dashed; }
    .badges { display: flex; flex-wrap: wrap; gap: .25rem; }
  `,
})
export class CommitteeMapComponent {
  private readonly service = inject(OrgChartService);
  private readonly names = inject(RecordNames);
  private readonly access = inject(AccessService);
  protected readonly lang = inject(LangService);
  protected readonly role = entityFormRoute('opportunity_contact_role');
  protected readonly contact = entityFormRoute('contact');

  /** The opportunity (route parameter or host input). */
  readonly id = input.required<string>();

  protected readonly deal = computed(() => this.names.record('opportunity', this.id()));
  protected readonly back = computed(() => `${entityFormRoute('opportunity').join('/')}?id=${this.id()}`);
  protected readonly turn = signal(0);
  protected readonly refused = signal<string | null>(null);
  /** The link just recorded, to take it back. */
  protected readonly made = signal<{ id: string; text: string } | null>(null);
  /** Whose influence is being recorded, without a mouse. */
  protected readonly picked = signal<string | null>(null);
  protected dragged: string | null = null;

  protected readonly mayAdd = computed(() => this.access.hasPrivilege('opportunity_contact_role.create'));
  protected readonly mayLink = computed(() => this.members().size > 1 && this.access.hasPrivilege('record_relationship.create'));

  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.committeeMap(id));
  private readonly members = computed(() => {
    const members = new Map<string, Member>();
    for (const one of this.found.value()?.contacts ?? []) {
      const known = members.get(one.contact_id);
      members.set(one.contact_id, {
        ...one,
        is_primary: one.is_primary || !!known?.is_primary,
        influence: known?.influence ?? one.influence,
        attitude: known?.attitude ?? one.attitude,
        roles: [...new Set([...(known?.roles ?? []), ...(one.role ? [one.role] : [])])],
      });
    }
    return members;
  });
  protected readonly layout = computed(() => {
    const map = this.found.value();
    return layoutChart(map ? committeeRoots(map) : [], this.lang.isRtl(), TALL);
  });
  protected readonly lines = computed(() => influenceLines(this.layout(), this.found.value()?.influences ?? []));

  constructor() {
    this.access.ready().subscribe();
  }

  protected member(contact: string): Member | undefined {
    return this.members().get(contact);
  }

  protected nameOf(contact: string | null | undefined): string {
    return (contact && this.member(contact)?.full_name) || this.lang.translate('names.unnamed');
  }

  /** What an option is called; one of somebody's own goes by its code. */
  protected label(group: 'roles' | 'attitudes' | 'influence', code: string): string {
    const key = `salesCommittee.${group}.${code}`;
    const label = this.lang.translate(key);
    return label === key ? code : label;
  }

  protected tone(attitude: string): 'good' | 'danger' | null {
    if (attitude === 'champion' || attitude === 'supporter') return 'good';
    return attitude === 'sceptic' || attitude === 'blocker' ? 'danger' : null;
  }

  /** Whether a link from the picked person to this one would be new. */
  protected mayTake(contact: string): boolean {
    return this.isNew(this.picked(), contact);
  }

  protected dropOn(event: Event, target: string): void {
    event.preventDefault();
    const from = this.dragged;
    this.dragged = null;
    this.link(from, target);
  }

  protected link(from: string | null, target: string): void {
    this.picked.set(null);
    if (!from || !this.isNew(from, target)) return;
    const text = this.lang.translate('salesCommittee.linked', { name: this.nameOf(from), other: this.nameOf(target) });
    this.refused.set(null);
    this.made.set(null);
    this.service.addInfluence(from, target).subscribe({
      next: ({ id }) => {
        this.made.set({ id, text });
        this.turn.update(turn => turn + 1);
      },
      error: (e: ApiError) => this.refused.set(this.lang.errorText(e)),
    });
  }

  protected takeBack(link: string): void {
    this.made.set(null);
    this.service.removeInfluence(link).subscribe({
      next: () => this.turn.update(turn => turn + 1),
      error: (e: ApiError) => this.refused.set(this.lang.errorText(e)),
    });
  }

  private isNew(from: string | null, target: string): boolean {
    return !!from && from !== target && !!this.member(target)
      && !this.found.value()?.influences.some(link => link.from_contact === from && link.to_contact === target);
  }
}
