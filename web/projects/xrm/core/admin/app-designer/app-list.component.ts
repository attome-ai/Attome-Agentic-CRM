import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { AppContextService } from '@attome/xrm/core/admin/data';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary, titleOf } from '@attome/xrm/model';

import { APP_ICON } from './app-designer.component';

/** A21-T3: the apps of this deployment, at `/xrm/admin/apps`: each a menu of its own for one kind of work. */
@Component({
  selector: 'xrm-app-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OwnerLayerBadgeComponent, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'appDesigner.title' | translate" [lead]="'appDesigner.lead' | translate">
        @if (apps()?.length) { <a class="btn-primary" data-testid="new-app" routerLink="/xrm/admin/apps/new/design"><i class="las la-plus" aria-hidden="true"></i>{{ 'appDesigner.new' | translate }}</a> }
      </base-page-header>
      @if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else if (!apps()) {
        <base-message kind="loading" />
      } @else {
        <ul class="card-grid" data-testid="apps">
          @for (app of apps(); track app.id) {
            <li class="card" [attr.data-app]="app.id">
              <h2><i [class]="app.icon || standard" aria-hidden="true"></i><a class="card-link" dir="auto" [routerLink]="['/xrm/admin/apps', app.id, 'design']">{{ nameOf(app) }}</a></h2>
              <p class="chip-list"><base-status [state]="app.published ? 'published' : 'draft'" /><xrm-owner-layer-badge [layer]="app.owner_layer" /></p>
              <p class="muted">{{ about(app) }}</p>
              <div class="btn-row-inline">
                <a class="btn" [routerLink]="['/xrm/admin/apps', app.id, 'design']"><i class="las la-pen" aria-hidden="true"></i>{{ 'appDesigner.edit' | translate }}</a>
                @if (app.published) { <button type="button" class="btn-text" data-testid="use-app" (click)="use(app)">{{ 'appDesigner.use' | translate }}</button> }
              </div>
            </li>
          }
        </ul>
        @if (!apps()!.length) {
          <base-message kind="empty" icon="las la-th-large" [heading]="'appDesigner.none' | translate" [text]="'appDesigner.noneText' | translate">
            <a class="btn-primary" data-testid="new-app" routerLink="/xrm/admin/apps/new/design">{{ 'appDesigner.new' | translate }}</a>
          </base-message>
        }
      }
    </section>
  `,
  styles: `
    .card { display: grid; align-content: start; gap: .625rem; }
    h2, p { margin: 0; }
    h2 { display: flex; align-items: center; gap: .625rem; }
    h2 > i { display: grid; flex: none; place-items: center; inline-size: 2.5rem; block-size: 2.5rem; border-radius: var(--radius); background: var(--color-accent-soft); color: var(--color-accent-hover); font-size: 1.375rem; }
    .card-link { min-inline-size: 0; color: inherit; overflow-wrap: anywhere; }
  `,
})
export class AppListComponent {
  private readonly model = inject(ModelService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(EntityNames);
  private readonly context = inject(AppContextService);

  protected readonly standard = APP_ICON;
  readonly apps = signal<readonly ObjectSummary[] | null>(null);
  readonly error = signal<string | null>(null);

  constructor() { this.load(); }

  load(): void {
    this.error.set(null);
    this.model.all('navigation').subscribe({
      next: apps => this.apps.set(apps),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  protected nameOf(app: ObjectSummary): string { return this.names.shipped(titleOf(app, this.lang.current())); }

  /** When it was changed, and whether that still waits to be published. */
  protected about(app: ObjectSummary): string {
    const changed = app.changed_at ? this.lang.translate('appDesigner.changed', { when: this.format.ago(app.changed_at) }) : '';
    return [changed, ...(app.published && app.state === 'draft' ? [this.lang.translate('appDesigner.waits')] : [])].filter(Boolean).join(' \u00b7 ');
  }

  /** The app as its people have it. */
  protected use({ id }: ObjectSummary): void { this.context.open({ id, has_menu: true }); }
}
