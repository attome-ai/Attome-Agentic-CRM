import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, statusTone } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { CellText, ListQuery, LiveBarComponent, answerOf } from '@attome/xrm/core/entity/list';
import type { MapViewMetadata } from '@attome/xrm/core/query/data';
import { DRAWN_AT_ONCE } from '../record-days';
import { MapPoint, PointTone, PointsMapComponent } from './points-map.component';

export { MAP_LIBRARY_LOADER } from './points-map.component';
export type { MapLibraryLoader, MapPoint, PointTone } from './points-map.component';

/** A state's colour on the map. */
const TONES: Readonly<Partial<Record<ReturnType<typeof statusTone>, PointTone>>> = { good: 'success', warning: 'warning', danger: 'danger' };

/** A geolocation value as stored (`{lat, lng}`, A2-T3) or as text
 * (`"lat,lng"`), or `null` when it is neither or out of range. Pure. */
export function pointOf(value: unknown): { lat: number; lng: number } | null {
  let lat: unknown;
  let lng: unknown;
  if (typeof value === 'string') {
    [lat, lng] = value.split(',').map(part => Number(part.trim()));
  } else if (value && typeof value === 'object') {
    lat = (value as Record<string, unknown>)['lat'];
    lng = (value as Record<string, unknown>)['lng'];
  }
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** The records of a list where they are. They stand as links under the map too, for the keyboard and for screen readers. */
@Component({
  selector: 'xrm-map-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LiveBarComponent, MessageComponent, PointsMapComponent, RouterLink, TranslatePipe],
  template: `
    @if (!settings().location_field) {
      <div class="card"><base-message kind="error" [text]="'recordList.map.unfinished' | translate" [canRetry]="false" /></div>
    } @else if (answer.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="query().again()" /></div>
    } @else if (!answer.records()) {
      <div class="card"><base-message kind="loading" [rows]="6" /></div>
    } @else {
      <xrm-points-map [points]="points()" (pointClick)="open($event)" />
      @if (cut(); as counts) { <p class="muted">{{ 'recordList.cut' | translate: counts }}</p> }
      @if (missing(); as count) { <p class="muted" data-testid="map-missing">{{ 'recordList.map.missing' | translate: { count: count, n: format.number(count) } }}</p> }
      @if (points().length) {
        <ul class="places" [attr.aria-label]="'entityViews.map.list' | translate">
          @for (point of points(); track point.id) {
            <li><a class="btn-link" dir="auto" [routerLink]="form()" [queryParams]="{ id: point.id }">{{ point.label }}</a></li>
          }
        </ul>
      }
      <xrm-live-bar [query]="query()" [shown]="ids()" />
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; --map-height: max(24rem, calc(100vh - 22rem)); }
    p { margin: 0; }
    .places { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin: 0; padding: 0; list-style: none; }
  `,
})
export class MapViewComponent {
  private readonly words = inject(CellText);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  protected readonly format = inject(LocalFormat);

  readonly query = input.required<ListQuery>();

  protected readonly settings = computed(() => (this.query().view()?.view_metadata ?? {}) as Partial<MapViewMetadata>);
  protected readonly form = computed(() => entityFormRoute(this.query().entity()));
  protected readonly answer = answerOf(this.query, () => DRAWN_AT_ONCE);
  protected readonly ids = computed(() => (this.answer.records() ?? []).map(record => record.id));

  readonly points = computed<MapPoint[]>(() => {
    const { location_field, label_field, color_field } = this.settings();
    const name = this.query().offered().find(column => column.name === label_field) ?? this.query().shown().at(0);
    return (this.answer.records() ?? []).flatMap(record => {
      const at = pointOf(record.data[location_field ?? '']);
      const colour = color_field ? String(record.data[color_field] ?? '') : '';
      return at ? [{
        id: record.id,
        label: (name && this.words.of(record, name)) || this.lang.translate('names.unnamed'),
        ...at,
        ...(/^#[0-9a-f]{3,8}$/i.test(colour) ? { color: colour } : { tone: TONES[statusTone(colour)] }),
      }] : [];
    });
  });
  /** How many of them say no place. */
  readonly missing = computed(() => (this.answer.records()?.length ?? 0) - this.points().length);
  protected readonly cut = computed(() => {
    const total = this.query().total() ?? 0;
    return total > DRAWN_AT_ONCE ? { most: this.format.number(DRAWN_AT_ONCE), total: this.format.number(total) } : null;
  });

  protected open(id: string): void { void this.router.navigate(this.form(), { queryParams: { id } }); }
}
