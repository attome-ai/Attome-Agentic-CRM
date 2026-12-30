import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { OrgChartService, type OrgNode } from './orgchart.service';
import { everybody, isLead, isUnder, layoutChart, matches } from './people-chart';

/** The last change, to take it back. */
interface Move {
  contact: string;
  text: string;
  previous: string | null;
}

/**
 * The org chart of an account: its people as cards under those they report
 * to, and below them who has no place yet. Branches past three levels open on
 * request, and a search marks who it finds. A card dropped on another makes
 * that one the manager; on a phone or with the keyboard one picks the person
 * and then the manager. Both can be taken back. In Arabic the chart runs from
 * the right.
 */
@Component({
  selector: 'xrm-sales-org-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, NgTemplateOutlet, PageHeaderComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack', '(keydown.escape)': 'picked.set(null)' },
  template: `
    <base-page-header [heading]="'salesOrgChart.title' | translate" [lead]="'salesOrgChart.lead' | translate" [crumb]="account()" [crumbLink]="back()">
      @if (access.hasPrivilege('contact.create')) {
        <a class="btn btn-primary" [routerLink]="contact" [queryParams]="{ account_ref: id() }" data-testid="add-person"><i class="las la-user-plus" aria-hidden="true"></i>{{ 'salesOrgChart.addPerson' | translate }}</a>
      }
    </base-page-header>
    <div class="filter-bar">
      <input type="search" class="search" data-testid="find" [attr.aria-label]="'salesOrgChart.search' | translate" [placeholder]="'salesOrgChart.search' | translate"
             [value]="query()" (input)="query.set($any($event.target).value)" />
      <label class="checkbox-row"><input type="checkbox" data-testid="group" [checked]="group()" (change)="group.set(!group())" />{{ 'salesOrgChart.group' | translate }}</label>
      <div class="seg" role="group" [attr.aria-label]="'salesOrgChart.zoom' | translate">
        <button type="button" data-testid="smaller" (click)="zoomBy(-0.1)" [attr.aria-label]="'salesOrgChart.zoomOut' | translate"><i class="las la-minus" aria-hidden="true"></i></button>
        <button type="button" data-testid="zoom" (click)="zoom.set(1)">{{ format.percent(zoom()) }}</button>
        <button type="button" (click)="zoomBy(0.1)" [attr.aria-label]="'salesOrgChart.zoomIn' | translate"><i class="las la-plus" aria-hidden="true"></i></button>
      </div>
      @if (query().trim()) { <span class="muted" role="status" data-testid="hits">{{ 'salesOrgChart.hits' | translate: { count: hits(), n: format.number(hits()) } }}</span> }
    </div>
    @if (refused(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (picked(); as who) {
      <div class="notice" role="status" data-testid="picking">
        <i class="las la-hand-pointer" aria-hidden="true"></i><p>{{ 'salesOrgChart.choose' | translate: { name: nameOf(who) } }}</p>
        <button type="button" class="btn-sm" data-testid="nobody" (click)="putUnder(who, null)">{{ 'salesOrgChart.nobody' | translate }}</button>
        <button type="button" class="btn-sm" data-testid="stop" (click)="picked.set(null)">{{ 'xrmForm.cancel' | translate }}</button>
      </div>
    } @else if (undo(); as move) {
      <div class="notice" data-tone="good" role="status" data-testid="moved">
        <i class="las la-check-circle" aria-hidden="true"></i><p>{{ move.text }}</p>
        <button type="button" class="btn-sm" data-testid="undo" (click)="takeBack(move)">{{ 'salesOrgChart.undo' | translate }}</button>
      </div>
    }
    @if (found.value(); as chart) {
      @if (chart.next_cursor) { <p class="notice" data-tone="warning" data-testid="partial"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'salesOrgChart.partial' | translate }}</p> }
      @if (layout().cards.length) {
        <div class="card canvas" [attr.aria-busy]="found.loading()">
          <!-- The layout mirrors x itself, so the drawing plane is always left to right. -->
          <div class="plane" dir="ltr" [style.--plane-zoom]="zoom()" [style.--plane-w]="layout().width + 'px'" [style.--plane-h]="layout().height + 'px'">
            <svg class="lines" [attr.viewBox]="'0 0 ' + layout().width + ' ' + layout().height" aria-hidden="true">
              @for (line of layout().connectors; track line.from + line.to) { <path class="line" [attr.d]="line.path" /> }
            </svg>
            @for (card of layout().cards; track card.node.id) {
              <div class="placed" [style.--at-x]="card.x + 'px'" [style.--at-y]="card.y + 'px'">
                <ng-container [ngTemplateOutlet]="person" [ngTemplateOutletContext]="{ $implicit: card.node, lead: card.lead }" />
              </div>
            }
          </div>
        </div>
      } @else if (!alone().length) {
        <base-message kind="empty" icon="las la-sitemap" [heading]="'salesOrgChart.empty' | translate" [text]="'salesOrgChart.emptyText' | translate" />
      }
      @if (alone().length) {
        <section class="card" data-testid="alone">
          <h2>{{ 'salesOrgChart.alone' | translate }}</h2>
          <p class="hint">{{ 'salesOrgChart.aloneText' | translate }}</p>
          <div class="people">
            @for (one of alone(); track one.id) { <ng-container [ngTemplateOutlet]="person" [ngTemplateOutletContext]="{ $implicit: one, lead: null }" /> }
          </div>
        </section>
      }
    } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else { <base-message kind="loading" /> }

    <ng-template #person let-one let-lead="lead">
      <article class="person" data-testid="person" [attr.data-id]="one.id" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" [attr.draggable]="mayChange()"
               [class.gone]="one.is_former_employee" [class.found]="isFound(one)" (dragstart)="dragged = one" (dragover)="$event.preventDefault()" (drop)="dropOn($event, one)">
        <a class="cell-link" draggable="false" [routerLink]="contact" [queryParams]="{ id: one.id }" dir="auto">{{ nameOf(one) }}</a>
        @if (one.job_title; as title) { <span dir="auto">{{ title }}</span> }
        @if (place(one); as where) { <span class="muted" dir="auto">{{ where }}</span> }
        @if (lead) { <span class="sr-only">{{ 'salesOrgChart.under' | translate: { name: nameOf(lead) } }}</span> }
        @if (isCutOff(one)) { <span class="muted" data-testid="cut-off">{{ 'salesOrgChart.hidden' | translate }}</span> }
        @if (one.collapsed_children; as more) {
          <button type="button" class="btn-link" data-testid="open-branch" (click)="open(one.id)">{{ 'salesOrgChart.more' | translate: { count: more, n: format.number(more) } }}</button>
        }
        @if (mayTake(one)) {
          <button type="button" class="take" data-testid="take" [attr.aria-label]="'salesOrgChart.under' | translate: { name: nameOf(one) }" (click)="putUnder(picked(), one)"></button>
        } @else if (mayChange() && (!picked() || picked()?.id === one.id)) {
          <button type="button" class="icon-btn pick" data-testid="pick" [attr.aria-pressed]="picked()?.id === one.id" [title]="'salesOrgChart.change' | translate"
                  [attr.aria-label]="'salesOrgChart.changeOf' | translate: { name: nameOf(one) }" (click)="picked.set(picked() ? null : one)"><i class="las la-exchange-alt" aria-hidden="true"></i></button>
        }
      </article>
    </ng-template>
  `,
  styleUrl: './people-chart.css',
  styles: '.people { display: flex; flex-wrap: wrap; gap: .75rem; }',
})
export class OrgChartComponent {
  private readonly service = inject(OrgChartService);
  private readonly names = inject(RecordNames);
  protected readonly access = inject(AccessService);
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly contact = entityFormRoute('contact');

  /** The account (route parameter). */
  readonly id = input.required<string>();

  protected readonly account = computed(() => this.names.record('account', this.id()));
  protected readonly back = computed(() => `${entityFormRoute('account').join('/')}?id=${this.id()}`);
  protected readonly group = signal(false);
  protected readonly query = signal('');
  protected readonly zoom = signal(1);
  protected readonly opened = signal<readonly string[]>([]);
  protected readonly turn = signal(0);
  protected readonly undo = signal<Move | null>(null);
  protected readonly refused = signal<string | null>(null);
  /** Whose manager is being chosen, without a mouse. */
  protected readonly picked = signal<OrgNode | null>(null);
  protected dragged: OrgNode | null = null;

  protected readonly found = answerTo(
    () => ({ id: this.id(), group: this.group(), opened: this.opened(), turn: this.turn() }),
    ({ id, group, opened }) => this.service.chart(id, group, opened),
  );
  /** Who stands at the top of something: without a manager, or with one who is not shown here. */
  private readonly tops = computed(() => [...(this.found.value()?.roots ?? []), ...(this.found.value()?.unplaced ?? [])]);
  protected readonly alone = computed(() => this.tops().filter(one => !isLead(one)));
  protected readonly layout = computed(() => layoutChart(this.tops().filter(isLead), this.lang.isRtl()));
  protected readonly hits = computed(() => everybody(this.tops()).filter(one => this.isFound(one)).length);
  protected readonly mayChange = computed(() => this.access.hasPrivilege('contact.update'));

  constructor() {
    this.access.ready().subscribe();
  }

  protected nameOf(person: OrgNode): string {
    return person.full_name || this.lang.translate('names.unnamed');
  }

  protected isFound(person: OrgNode): boolean {
    return matches(person, this.query());
  }

  /** Has a manager, but one who left, works elsewhere, or is not for this reader. */
  protected isCutOff(person: OrgNode): boolean {
    return !!this.found.value()?.unplaced.some(one => one.id === person.id);
  }

  /** Where somebody works: the department, and the company when the whole group is shown. */
  protected place(person: OrgNode): string {
    const department = (this.lang.isRtl() && person.department_ar) || person.department;
    const company = this.group() ? this.found.value()?.companies.find(one => one.id === person.account_id)?.name : null;
    return [department, company].filter(Boolean).join(' · ');
  }

  protected zoomBy(step: number): void {
    this.zoom.update(z => Math.min(2, Math.max(0.3, Math.round((z + step) * 10) / 10)));
  }

  protected open(person: string): void {
    this.opened.update(list => (list.includes(person) ? list : [...list, person]));
  }

  /** Whether the picked person can report to this one. */
  protected mayTake(person: OrgNode): boolean {
    const who = this.picked();
    return !!who && !isUnder(this.tops(), who.id, person.id);
  }

  protected dropOn(event: Event, manager: OrgNode): void {
    event.preventDefault();
    const moved = this.dragged;
    this.dragged = null;
    if (moved && moved.id !== manager.id) this.putUnder(moved, manager);
  }

  protected putUnder(person: OrgNode | null, manager: OrgNode | null): void {
    this.picked.set(null);
    if (!person) return;
    if (manager && isUnder(this.tops(), person.id, manager.id)) {
      this.undo.set(null);
      this.refused.set(this.lang.translate('salesOrgChart.loop'));
      return;
    }
    const name = this.nameOf(person);
    const text = manager
      ? this.lang.translate('salesOrgChart.moved', { name, manager: this.nameOf(manager) })
      : this.lang.translate('salesOrgChart.movedTop', { name });
    this.setManager(person.id, manager?.id ?? null, previous => ({ contact: person.id, text, previous }));
  }

  protected takeBack(move: Move): void {
    this.setManager(move.contact, move.previous, () => null);
  }

  private setManager(contact: string, manager: string | null, then: (previous: string | null) => Move | null): void {
    this.refused.set(null);
    this.service.setManager(contact, manager).subscribe({
      next: answer => {
        this.undo.set(then(answer.previous_manager_id ?? null));
        this.turn.update(turn => turn + 1);
      },
      error: (e: ApiError) => {
        this.undo.set(null);
        this.refused.set(this.lang.errorText(e));
      },
    });
  }
}
