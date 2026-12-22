import { Injectable } from '@angular/core';
import type { Translation } from '@jsverse/transloco';

/**
 * One layer's own strings (NGB-5.2a, D-761): English bundled with the layer
 * or loaded when the layer mounts, Arabic fetched the first time Arabic is
 * needed. B20-T1: `loaders` adds the layer's catalogue for any other
 * configured language, keyed by its code.
 */
export interface LayerCatalog {
  /** The catalog itself, or a loader for a layer that keeps it in its own chunk. */
  readonly en: Translation | (() => Promise<Translation>);
  readonly loadAr: () => Promise<Translation>;
  readonly loaders?: Readonly<Record<string, () => Promise<Translation>>>;
  /**
   * AA14-T6: English that no first render waits for. It loads when the
   * browser is first idle, or as soon as `allCatalogsReady` (the
   * `allLayerCatalogsReady` guard) asks; `catalogsReady` does not wait for it.
   */
  readonly deferred?: boolean;
}

/** The layer's own loader for `lang`, if it has one. */
export function layerLoader(layer: LayerCatalog, lang: string): (() => Promise<Translation>) | undefined {
  return lang === 'ar' ? layer.loadAr : layer.loaders?.[lang];
}

/**
 * Where `provideLayerCatalog()` records a layer. A dependency-free root
 * service, so registering never constructs `LangService` (and with it
 * Transloco and `ATTOME_CONFIG`) in an injector that has neither.
 */
@Injectable({ providedIn: 'root' })
export class LayerCatalogRegistry {
  private readonly all: LayerCatalog[] = [];
  private listener: ((layer: LayerCatalog) => void) | null = null;
  /** Deferred English catalogs still to land. */
  private pending = 0;
  private startDeferred: (() => void) | null = null;

  get layers(): readonly LayerCatalog[] {
    return this.all;
  }

  /** Idempotent per English catalog (or loader): a layer mounted on two routes registers once. */
  add(layer: LayerCatalog): void {
    if (this.all.some(l => l.en === layer.en)) return;
    this.all.push(layer);
    this.listener?.(layer);
  }

  /** `LangService` counts a deferred catalog in, and says how to load it now. */
  expectDeferred(start: () => void): void {
    this.pending += 1;
    this.startDeferred = start;
  }

  /** A deferred catalog landed (or failed: its keys are then really missing). */
  deferredSettled(): void {
    this.pending -= 1;
  }

  /**
   * A key no loaded catalog has: `true` when a deferred one may still bring
   * it, which this also starts loading at once.
   */
  mayStillArrive(): boolean {
    if (this.pending <= 0) return false;
    this.startDeferred?.();
    return true;
  }

  listen(listener: (layer: LayerCatalog) => void): void {
    this.listener = listener;
  }
}
