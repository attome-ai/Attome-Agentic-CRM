import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ATTOME_CONFIG } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { listProviders, openedList, testColumn, testField, testView } from '../../../../testing/list';
import { MAP_LIBRARY_LOADER, MapViewComponent, pointOf } from './map-view.component';

/** A MapLibre stand-in that records what the component asks of it. */
function fakeLibrary() {
  const maps: FakeMap[] = [];
  class FakeMap {
    readonly options: Record<string, unknown>;
    readonly sources: Record<string, Record<string, unknown>> = {};
    readonly layers: Record<string, unknown>[] = [];
    readonly handlers: Record<string, (event: unknown) => void> = {};
    fitted = false;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      maps.push(this);
    }
    on(event: string, layerOrHandler: unknown, handler?: (event: unknown) => void): void {
      if (event === 'load' && typeof layerOrHandler === 'function') {
        (layerOrHandler as () => void)();
      } else if (typeof layerOrHandler === 'string' && handler) {
        this.handlers[`${event}:${layerOrHandler}`] = handler;
      }
    }
    addSource(id: string, source: Record<string, unknown>): void { this.sources[id] = source; }
    addLayer(layer: Record<string, unknown>): void { this.layers.push(layer); }
    getSource(): undefined { return undefined; }
    jumpTo(): void { this.fitted = true; }
    fitBounds(): void { this.fitted = true; }
    easeTo(): void { /* not used */ }
    remove(): void { /* nothing to free */ }
  }
  class FakeBounds { extend(): this { return this; } }
  return { maps, library: { Map: FakeMap, LngLatBounds: FakeBounds } };
}

describe('pointOf (B15-T2)', () => {
  it('reads a stored point, the lat,lng text, and refuses the rest', () => {
    expect(pointOf({ lat: 24.71, lng: 46.67 })).toEqual({ lat: 24.71, lng: 46.67 });
    expect(pointOf('21.49, 39.19')).toEqual({ lat: 21.49, lng: 39.19 });
    expect(pointOf({ lat: 91, lng: 0 })).toBeNull();
    expect(pointOf('north')).toBeNull();
    expect(pointOf(null)).toBeNull();
  });
});

describe('MapViewComponent (B15-T2)', () => {
  const VIEW = testView({ kind: 'map', view_metadata: { location_field: 'location', label_field: 'name' } });

  async function create(rows: Record<string, unknown>[], total = rows.length, view = VIEW) {
    const { maps, library } = fakeLibrary();
    const { asked, providers } = listProviders(
      { views: [view], fields: [testField('name'), testField('location', 'geolocation')], columns: [testColumn('name')], rows, total }, {},
      { get: vi.fn(() => of({ items: [{ key: 'maps.attribution', value: 'Example tiles' }] })) },
    );
    TestBed.configureTestingModule({
      imports: [MapViewComponent],
      providers: [
        ...providers, { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://api.test' } }, { provide: MAP_LIBRARY_LOADER, useValue: () => Promise.resolve(library) },
      ],
    });
    const query = openedList();
    const fixture = TestBed.createComponent(MapViewComponent);
    fixture.componentRef.setInput('query', query);
    // The records are read, then the map draws (its library and settings are awaited).
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await new Promise(resolve => setTimeout(resolve));
    }
    fixture.detectChanges();
    return { fixture, maps, asked, el: fixture.nativeElement as HTMLElement };
  }

  it('places the records that have a location, clustered, on tiles from the server', async () => {
    const { maps, asked, el } = await create([
      { id: 'a', name: 'Riyadh office', location: { lat: 24.71, lng: 46.67 } },
      { id: 'b', name: 'Jeddah office', location: '21.49,39.19' },
      { id: 'c', name: 'No address', location: null },
    ]);
    expect(asked.mock.lastCall?.[1]).toBe(500);
    expect(maps.length).toBe(1);
    const map = maps[0];
    const style = map.options['style'] as { sources: { tiles: { tiles: string[]; attribution: string } } };
    // The browser asks the deployment, never the tile server (the page's CSP).
    expect(style.sources.tiles.tiles).toEqual(['http://api.test/api/v1/maps/tiles/{z}/{x}/{y}']);
    expect(style.sources.tiles.attribution).toBe('Example tiles');
    const records = map.sources['records'] as { cluster: boolean; data: { features: unknown[] } };
    expect(records.cluster).toBe(true);
    expect(records.data.features.length).toBe(2);
    expect(map.layers.map(layer => layer['id'])).toEqual(['clusters', 'points']);
    expect(map.fitted).toBe(true);
    expect([...el.querySelectorAll('.places a')].map(link => link.getAttribute('href'))).toEqual(['/xrm/entity/deal/form?id=a', '/xrm/entity/deal/form?id=b']);
    expect(el.querySelector('[data-testid="map-missing"]')?.textContent).toContain('recordList.map.missing 1 1');
  });

  it('opens a record from its place', async () => {
    const { maps } = await create([{ id: 'a', name: 'Riyadh office', location: { lat: 24.71, lng: 46.67 } }]);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    maps[0].handlers['click:points']({ features: [{ properties: { id: 'a' } }] });
    expect(navigate).toHaveBeenCalledWith(['/xrm', 'entity', 'deal', 'form'], { queryParams: { id: 'a' } });
  });

  it('says when it shows only the first records, and when nobody said where they are', async () => {
    const { el } = await create([{ id: 'a', name: 'A', location: { lat: 1, lng: 1 } }], 900);
    expect(el.textContent).toContain('recordList.cut 500 900');
    TestBed.resetTestingModule();
    expect((await create([], 0, testView({ kind: 'map' }))).el.textContent).toContain('recordList.map.unfinished');
  });
});
