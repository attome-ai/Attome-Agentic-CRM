import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent } from '@attome/base/ui';
import { type ModuleConfiguration, MenuService, ModuleAdminService, type RuntimeModule, appName } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

/** The part everything else stands on: the server never switches it off. */
const CORE = 'core';

/** Y4-T5: the switched-on modules that need `name` on. */
export function dependantsOf(name: string, modules: readonly RuntimeModule[]): string[] {
  return modules.filter(module => module.enabled && module.name !== name && (module.depends_on ?? []).includes(name)).map(module => module.name);
}

/** The modules that have to be on for `name`, itself included, and are not yet. */
export function missingFor(name: string, modules: readonly RuntimeModule[], seen = new Set<string>()): string[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const module = modules.find(one => one.name === name);
  if (!module) return [];
  return [...(module.depends_on ?? []).flatMap(needed => missingFor(needed, modules, seen)), ...(module.enabled ? [] : [name])];
}

/**
 * Which parts of Attome run here. A module that is off shows no pages and
 * answers no program; its records stay. One that others need stays on until
 * they are off (Y4-T5), and one that needs others brings them along.
 */
@Component({
  selector: 'xrm-module-management',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'modulesPage.title' | translate" [lead]="'modulesPage.lead' | translate">
        @if (answer.value()?.enabled) {
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate" testId="modules-more">
            <button type="button" role="menuitem" class="danger" data-testid="all-off" (click)="allOff()">{{ 'modulesPage.allOff' | translate }}</button>
          </base-menu>
        }
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (answer.value()?.enabled === false) {
        <div class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i><p>{{ 'modulesPage.onlyCore' | translate }}</p>
          <button type="button" class="btn" data-testid="all-back" [disabled]="busy()" (click)="allBack()">{{ 'modulesPage.allBack' | translate }}</button></div>
      }

      <base-data-table rowKey="name" testId="modules" sort="module" [columns]="columns()" [rows]="modules()" [error]="answer.error()"
                       [label]="'modulesPage.title' | translate" (retry)="reload()">
        <ng-template [baseCell]="modules()" column="on" let-row>
          @if (row.name === core) { {{ 'modulesPage.always' | translate }} } @else {
            <input type="checkbox" role="switch" [attr.data-switch]="row.name" [attr.aria-label]="name(row.name)" [checked]="row.enabled"
                   [disabled]="busy() || !answer.value()?.enabled || (row.enabled && neededBy(row).length > 0)" (change)="turn(row, $any($event.target))" />
          }
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class ModuleManagementComponent {
  private readonly service = inject(ModuleAdminService);
  private readonly menu = inject(MenuService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly core = CORE;
  private readonly round = signal(0);
  protected readonly answer = answerTo(() => this.round() + 1, () => this.service.getModuleConfiguration());
  protected readonly modules = computed(() => this.answer.value()?.modules);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly columns = computed<DataColumn<RuntimeModule>[]>(() => {
    const say = (key: string): string => this.lang.translate(`modulesPage.${key}`);
    return [
      { key: 'module', label: say('module'), value: row => this.name(row.name), note: row => this.about(row.name) },
      { key: 'needs', label: say('needs'), sortable: false, wideOnly: true, value: row => this.names(row.depends_on ?? []),
        note: row => this.neededBy(row).length ? this.lang.translate('modulesPage.neededBy', { names: this.names(this.neededBy(row)) }) : null },
      { key: 'active_users_30d', label: say('people'), kind: 'number' },
      { key: 'on', label: say('on'), kind: 'yes-no', value: row => row.enabled, choose: say('onAndOff') },
    ];
  });

  protected reload(): void { this.round.update(round => round + 1); }

  protected name(module: string): string { return appName(module, this.lang); }

  private about(module: string): string {
    const key = `modulesPage.about.${module}`;
    const words = this.lang.translate(key);
    return words === key ? '' : words;
  }

  protected neededBy(row: RuntimeModule): string[] { return dependantsOf(row.name, this.modules() ?? []); }

  private names(modules: readonly string[]): string { return this.format.list(modules.map(one => this.name(one))); }

  protected async turn(row: RuntimeModule, field: HTMLInputElement): Promise<void> {
    const on = field.checked;
    // The switch follows what is saved, not the click.
    field.checked = !on;
    const all = this.modules() ?? [];
    const change = on ? missingFor(row.name, all) : [row.name];
    const others = change.filter(name => name !== row.name);
    const say = (key: string): string => this.lang.translate(`modulesPage.${key}`, { name: this.name(row.name), names: this.names(others), count: others.length });
    if (!on && !await this.dialogs.confirm({ title: say('offTitle'), message: say('offText'), confirmText: say('offGo'), variant: 'danger' })) return;
    if (others.length && !await this.dialogs.confirm({ title: say('withTitle'), message: say('withText'), confirmText: say('withGo') })) return;
    const wanted = new Set(change);
    await this.save(true, all.filter(one => wanted.has(one.name) ? on : one.enabled), say(on ? 'isOn' : 'isOff'));
  }

  protected async allOff(): Promise<void> {
    const say = (key: string): string => this.lang.translate(`modulesPage.${key}`);
    if (!await this.dialogs.confirm({ title: say('allOffTitle'), message: say('allOffText'), confirmText: say('allOffGo'), variant: 'danger' })) return;
    await this.save(false, this.chosen(), say('areOff'));
  }

  protected async allBack(): Promise<void> { await this.save(true, this.chosen(), this.lang.translate('modulesPage.areBack')); }

  private chosen(): RuntimeModule[] { return (this.modules() ?? []).filter(one => one.enabled); }

  private async save(enabled: boolean, modules: readonly RuntimeModule[], words: string): Promise<void> {
    this.failed.set(null);
    this.done.set(null);
    this.busy.set(true);
    try {
      await firstValueFrom<ModuleConfiguration>(this.service.updateModuleConfiguration(enabled, modules.map(one => one.name)));
      this.done.set(words);
      // The menu shows the pages of the modules that are on.
      this.menu.load();
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
