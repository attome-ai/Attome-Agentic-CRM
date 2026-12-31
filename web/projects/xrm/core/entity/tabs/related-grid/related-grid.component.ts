import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { EntityListComponent } from '@attome/xrm/core/entity/list';
import { catchError, of } from 'rxjs';

import { ContinuousScanDialogComponent } from './continuous-scan-dialog.component';

export interface RelatedGridFilter { field: string; value: string; }

/**
 * The records of one type that belong to the record on the page: its
 * deliverables, its contacts. A new one starts with the same links.
 */
@Component({
  selector: 'xrm-related-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContinuousScanDialogComponent, EntityListComponent, TranslatePipe],
  template: `
    @if (canScan()) {
      <div class="filter-bar">
        <button type="button" class="btn btn-sm" data-testid="scan-lines" (click)="scanOpen.set(true)">
          <i class="las la-barcode" aria-hidden="true"></i>{{ 'relatedGrid.scan.open' | translate }}
        </button>
      </div>
    }
    @if (scanOpen() && scanField(); as field) {
      <xrm-continuous-scan-dialog [entityName]="entityName()" [valueField]="field.name" [numeric]="field.field_type === 'number'" [links]="filters()" (closed)="scanned()" />
    }
    <attome-metadata-list [entityName]="entityName()" [fixedFilters]="links()" [initialViewId]="viewId()" [pageSize]="pageSize()"
                          [allowCreate]="allowCreate()" (newClick)="add()" />
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class RelatedGridComponent {
  private readonly router = inject(Router);
  private readonly entities = inject(EntityService);
  private readonly flags = inject(FeatureFlagsService);

  readonly entityName = input.required<string>();
  readonly filters = input.required<readonly RelatedGridFilter[]>();
  /** The view it starts with; else the one the type has for lists inside a record. */
  readonly viewId = input<string | null>(null);
  readonly pageSize = input(10);
  readonly allowCreate = input(false);

  /** B16-T10: the field a scan fills, the first text or number field with scanning on. */
  readonly scanField = signal<FieldSchema | null>(null);
  readonly scanOpen = signal(false);
  readonly canScan = computed(() => this.allowCreate() && this.scanField() !== null && this.flags.isOn('scan.continuous_enabled'));

  protected readonly links = computed(() => this.filters().map(({ field, value }) => ({ field, op: 'eq', value })));
  private readonly list = viewChild(EntityListComponent);

  constructor() {
    effect(onCleanup => {
      const entity = this.entityName();
      const reading = untracked(() => {
        this.flags.ensureLoaded();
        this.scanField.set(null);
        return this.entities.getSchema(entity).pipe(catchError(() => of(null))).subscribe(schema => {
          const scanned = schema?.fields.find(field => {
            const scan = (field.options as { scan?: { enabled?: boolean } } | null)?.scan;
            return !!scan && scan.enabled !== false && (field.field_type === 'text' || field.field_type === 'number');
          });
          this.scanField.set(scanned ?? null);
        });
      });
      onCleanup(() => reading.unsubscribe());
    });
  }

  refresh(): void { this.list()?.refresh(); }

  protected scanned(): void {
    this.scanOpen.set(false);
    this.refresh();
  }

  protected add(): void {
    const queryParams = Object.fromEntries(this.filters().map(({ field, value }) => [field, value]));
    void this.router.navigate(entityFormRoute(this.entityName()), { queryParams });
  }
}
