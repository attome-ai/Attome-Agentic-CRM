import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { AuthService, LangService, LocalNumberPipe, TranslatePipe } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AppContextService } from '../../services/app-context.service';
import { menuLabel } from '../../shell-sidebar/menu-label';
import { homeShortcuts } from './home-shortcuts';

/**
 * The home page until someone builds a home dashboard: a greeting and the
 * everyday record lists with how many records the person can see in each. A
 * list whose count is refused shows no card.
 */
@Component({
  selector: 'xrm-home-start',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LocalNumberPipe, RouterLink, TranslatePipe],
  template: `
    <section class="hs" aria-labelledby="hs-title">
      <h1 id="hs-title">
        @if (person(); as name) { {{ 'homeStart.helloName' | translate: { name } }} }
        @else { {{ 'homeStart.hello' | translate }} }
      </h1>
      @if (cards().length) {
        <p class="hs-lead">{{ 'homeStart.lead' | translate }}</p>
        <ul class="hs-cards">
          @for (card of cards(); track card.entity) {
            <li>
              <a class="hs-card" [routerLink]="card.route" [attr.data-home-card]="card.entity">
                <i [class]="card.icon + ' hs-icon'" aria-hidden="true"></i>
                <span class="hs-name">{{ card.label }}</span>
                <strong class="hs-count">
                  @if (card.count !== undefined) { {{ card.count | localNumber }} } @else { <span aria-hidden="true">…</span> }
                </strong>
              </a>
            </li>
          }
        </ul>
      } @else {
        <p class="hs-lead">{{ 'homeStart.pickFromMenu' | translate }}</p>
      }
      <p class="hs-foot">
        <a routerLink="/xrm/entity/attome_dashboard/list">{{ 'homeStart.dashboards' | translate }}</a>
      </p>
    </section>
  `,
  styles: [`
    .hs { max-inline-size: 70rem; }
    h1 { margin: 0; font-size: 1.5rem; color: var(--color-text-primary); }
    .hs-lead { margin-block: 0.35rem 1.25rem; color: var(--color-text-secondary); }
    .hs-cards {
      list-style: none; margin: 0; padding: 0;
      display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr));
    }
    .hs-card {
      display: grid; grid-template-columns: auto 1fr; gap: 0.35rem 0.6rem; align-items: center;
      padding: 1rem; border: 1px solid var(--color-border); border-radius: 0.75rem;
      background: var(--color-bg-alt); color: var(--color-text-primary); text-decoration: none;
    }
    .hs-card:hover, .hs-card:focus-visible { border-color: var(--color-accent); }
    .hs-icon { font-size: 1.35rem; color: var(--color-accent); }
    .hs-name { font-size: 0.9rem; font-weight: 600; }
    .hs-count { grid-column: 1 / -1; font-size: 1.6rem; font-variant-numeric: tabular-nums; }
    .hs-foot { margin-block-start: 1.5rem; font-size: 0.85rem; }
    .hs-foot a { color: var(--color-accent); }
  `],
})
export class HomeStartComponent {
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly context = inject(AppContextService);
  private readonly destroyRef = inject(DestroyRef);

  /** A list's count; `null` when it was refused. */
  private readonly counts = signal<Record<string, number | null>>({});
  private readonly shortcuts = computed(() => homeShortcuts(this.context.menu()));

  readonly person = computed(() => this.auth.profile()?.user_name?.trim() ?? '');
  readonly cards = computed(() => this.shortcuts()
    .filter(s => this.counts()[s.entity] !== null)
    .map(s => ({
      ...s, icon: s.icon || 'las la-folder',
      label: menuLabel(s.name, this.lang.current()),
      count: this.counts()[s.entity] ?? undefined,
    })));

  constructor() {
    effect(() => {
      const shortcuts = this.shortcuts();
      untracked(() => {
        for (const { entity } of shortcuts) {
          if (entity in this.counts()) continue;
          this.entities.list(entity, { limit: 1 }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: page => this.counts.update(c => ({ ...c, [entity]: page.meta.total })),
            error: () => this.counts.update(c => ({ ...c, [entity]: null })),
          });
        }
      });
    });
  }
}
