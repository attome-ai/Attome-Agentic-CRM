import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ATTOME_CONFIG, LangService, TranslatePipe, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { ContentAdminService, type ContentSpace } from '../services/content-admin.service';
import { type PageRow, pageTree } from '../web-page';
import { MovePageComponent } from './move-page.component';
import { NewPageComponent } from './new-page.component';
import { SpaceFormComponent } from './space-form.component';

/** Where the list is; a page's editor stands at its id below it. */
export const WEB_PAGES = '/xrm/admin/content/pages';

/** What is open beside the list: a new page (maybe below another), a page on its way elsewhere, or a space. */
type Open = { page: { below: string | null } } | { move: PageRow } | { space: ContentSpace | null };

/**
 * The web pages of one space as they stand below one another (`?space=`; the
 * first by name when the address names none), and the spaces themselves.
 */
@Component({
  selector: 'xrm-web-pages',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTableComponent, MenuComponent, MessageComponent, MovePageComponent, NewPageComponent, OutcomeComponent, PageHeaderComponent, RouterLink, RowActionsDirective,
    SpaceFormComponent, TranslatePipe,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'webPages.title' | translate" [lead]="'webPages.lead' | translate">
        @if (shown(); as space) {
          @if (rows()?.length) { <button type="button" class="btn-primary" data-new-page (click)="open.set({ page: { below: null } })">{{ 'webPages.new' | translate }}</button> }
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn" testId="space-menu" [label]="'ui.moreActions' | translate">
            <button type="button" role="menuitem" data-space="settings" (click)="open.set({ space })"><i class="las la-cog" aria-hidden="true"></i>{{ 'webPages.spaceSettings' | translate }}</button>
            <button type="button" role="menuitem" data-space="new" (click)="open.set({ space: null })"><i class="las la-plus" aria-hidden="true"></i>{{ 'webPages.newSpace' | translate }}</button>
            <hr role="separator" />
            <button type="button" role="menuitem" class="danger" data-space="delete" (click)="removeSpace(space)"><i class="las la-trash" aria-hidden="true"></i>{{ 'webPages.deleteSpace' | translate }}</button>
          </base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />

      @if (spaces.value()?.length === 0) {
        <div class="card">
          <base-message kind="empty" icon="las la-globe" [heading]="'webPages.noSpace' | translate" [text]="'webPages.noSpaceText' | translate">
            <button type="button" class="btn-primary" data-space="new" (click)="open.set({ space: null })">{{ 'webPages.newSpace' | translate }}</button>
          </base-message>
        </div>
      } @else {
        <base-data-table testId="web-pages" [columns]="columns()" [rows]="rows()" [error]="spaces.error() || pages.error()" (retry)="reload()" [label]="'webPages.title' | translate"
                         [searchLabel]="'webPages.find' | translate" [emptyHeading]="'webPages.none' | translate" [emptyText]="'webPages.noneText' | translate">
          @if (choices().length > 1) {
            <select tableFilter data-testid="space" [attr.aria-label]="'webPages.space' | translate" (change)="show($any($event.target).value)">
              @for (one of choices(); track one.id) { <option [value]="one.id" [selected]="one.id === shown()?.id">{{ one.name }}</option> }
            </select>
          }
          <ng-template [baseRowActions]="rows()" let-row>
            <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
              <a role="menuitem" [routerLink]="[root, row.id]"><i class="las la-pen" aria-hidden="true"></i>{{ 'webPages.edit' | translate }}</a>
              @if (row.status === 'published') {
                <a role="menuitem" target="_blank" rel="noopener" data-act="open" [href]="addressOf(row)"><i class="las la-external-link-alt" aria-hidden="true"></i>{{ 'webPages.openPage' | translate }}</a>
              }
              <button type="button" role="menuitem" data-act="add" (click)="open.set({ page: { below: row.id } })"><i class="las la-plus" aria-hidden="true"></i>{{ 'webPages.addBelow' | translate }}</button>
              <button type="button" role="menuitem" data-act="move" (click)="open.set({ move: row })"><i class="las la-level-down-alt" aria-hidden="true"></i>{{ 'webPages.move' | translate }}</button>
              <hr role="separator" />
              <button type="button" role="menuitem" class="danger" data-act="delete" (click)="remove(row)"><i class="las la-trash" aria-hidden="true"></i>{{ 'webPages.delete' | translate }}</button>
            </base-menu>
          </ng-template>
          <button emptyAction type="button" class="btn-primary" data-new-page (click)="open.set({ page: { below: null } })">{{ 'webPages.new' | translate }}</button>
        </base-data-table>
      }
    </section>

    @if (open(); as what) {
      @if ($any(what).page; as page) {
        <xrm-new-page [space]="shown()!.id" [pages]="rows() ?? []" [below]="page.below" (made)="goTo($event.id)" (closed)="open.set(null)" />
      } @else if ($any(what).move; as page) {
        <xrm-move-page [page]="page" [pages]="rows() ?? []" (moved)="done('moved', { title: page.title })" (closed)="open.set(null)" />
      } @else {
        <xrm-space-form [space]="$any(what).space" (kept)="keptSpace($event, !$any(what).space)" (closed)="open.set(null)" />
      }
    }
  `,
})
export class WebPagesComponent {
  private readonly service = inject(ContentAdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly site = inject(ATTOME_CONFIG).apiUrl;

  /** The space whose pages show. */
  readonly space = input<string>();
  protected readonly root = WEB_PAGES;

  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());
  protected readonly open = signal<Open | null>(null);

  protected readonly spaces = answerTo(() => this.turn() + 1, () => this.service.spaces());
  protected readonly choices = computed(() => [...this.spaces.value() ?? []].sort((a, b) => compareText(a.name, b.name, this.lang.intlLocale())));
  protected readonly shown = computed(() => this.choices().find(({ id }) => id === this.space()) ?? this.choices().at(0) ?? null);
  private readonly wanted = computed(() => this.shown()?.id ?? null);
  protected readonly pages = answerTo(
    () => { const space = this.wanted(); return space ? { space, turn: this.turn() } : null; },
    ({ space }) => this.service.pages(space).pipe(map(pages => ({ space, pages }))));
  protected readonly rows = computed(() => {
    const found = this.pages.value();
    return found && found.space === this.wanted() ? pageTree(found.pages, this.lang.intlLocale()) : null;
  });

  protected readonly columns = computed<DataColumn<PageRow>[]>(() => [
    { key: 'title', label: this.say('page'), link: ({ id }) => `${WEB_PAGES}/${id}`, indent: ({ depth }) => depth },
    { key: 'url_path', label: this.say('address'), kind: 'code' },
    { key: 'status', label: this.say('state'), kind: 'status', choose: this.say('allStates') },
    { key: 'updated_at', label: this.say('changed'), kind: 'ago', wideOnly: true },
  ]);

  protected addressOf({ url_path }: PageRow): string { return new URL(url_path, this.site || location.origin).href; }
  protected goTo(id: string): void { void this.router.navigate([WEB_PAGES, id]); }
  protected show(space: string): void { void this.router.navigate([WEB_PAGES], { queryParams: { space } }); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected done(key: string, args: Record<string, string>): void {
    this.open.set(null);
    this.work.clear();
    this.work.done.set(this.lang.translate(`webPages.${key}`, args));
    this.reload();
  }

  protected keptSpace({ id, name }: ContentSpace, isNew: boolean): void {
    this.done(isNew ? 'spaceMade' : 'spaceSaved', { name });
    if (isNew) this.show(id);
  }

  protected async remove(page: PageRow): Promise<void> {
    const { id, title } = page;
    const holds = this.rows()?.some(({ parent_page_id }) => parent_page_id === id);
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('webPages.deleteAsk', { title }), confirmText: this.say('delete'), variant: 'danger',
      message: [page.status === 'published' ? this.say('deleteOnline') : this.say('deleteDraft'), holds ? this.say('deleteHolds') : ''].filter(Boolean).join(' '),
    });
    if (sure) await this.work.run(this.service.remove(id), this.lang.translate('webPages.deleted', { title }));
  }

  /** Its pages would stay online without being in any list: they go first. */
  protected async removeSpace({ id, name }: ContentSpace): Promise<void> {
    if (this.rows()?.length !== 0) {
      this.work.clear();
      this.work.failed.set(this.lang.translate('webPages.spaceInUse', { name }));
      return;
    }
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('webPages.deleteSpaceAsk', { name }), message: this.say('deleteSpaceText'), confirmText: this.say('deleteSpace'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.removeSpace(id), this.lang.translate('webPages.spaceDeleted', { name }));
  }

  private say(key: string): string { return this.lang.translate(`webPages.${key}`); }
}
