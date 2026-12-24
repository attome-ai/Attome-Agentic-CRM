import { Injectable, computed, inject, signal } from '@angular/core';
import { SdkService } from '@attome/base';
import { MenuService } from './menu.service';

/** `GET /api/v1/apps`: one app this person may use (`app_admin.rs`, `AvailableApp`). */
export interface AvailableApp {
  id: string;
  name: string;
  icon: string;
  sidebar_root_ref: string | null;
  default_dashboard_ref: string | null;
  /** The record types the app is about: they narrow the menu, and decide nothing about access (D-467). */
  entities: string[];
  /** It was made in the app designer and brings a menu of its own. */
  has_menu: boolean;
}

export const APP_SELECTION_STORAGE_KEY = 'attome:selected-app';

/**
 * The apps this person may use and the one they picked. The menu shows that
 * app's own menu or its record types, and the home page its dashboard; it
 * never decides what somebody may open. The choice is kept in this browser;
 * an app that is no longer there counts as none.
 */
@Injectable({ providedIn: 'root' })
export class AppContextService {
  private readonly sdk = inject(SdkService);
  private readonly menu = inject(MenuService);
  private readonly selectedId = signal<string | null>(this.readStoredSelection());
  private readonly list = signal<AvailableApp[]>([]);
  readonly apps = this.list.asReadonly();

  /** False until the apps were asked for once, whatever the answer. */
  readonly loaded = signal(false);
  readonly selectedApp = computed(() => this.apps().find(app => app.id === this.selectedId()) ?? null);

  /** Loads the apps. Without them the menu is whole and no picker shows. */
  load(): void {
    this.sdk.get<AvailableApp[]>('/api/v1/apps').subscribe({
      next: apps => { this.list.set(apps); this.loaded.set(true); },
      error: () => { this.list.set([]); this.loaded.set(true); },
    });
  }

  /** Picks an app; one with a menu of its own also opens the page its people start with. */
  open(app: Pick<AvailableApp, 'id' | 'has_menu'>): void {
    this.select(app.id);
    if (app.has_menu) this.menu.begin(app.id);
  }

  /** An app was changed: the list is read again, and the menu when it is the one in use. */
  changed(): void {
    this.load();
    this.menu.reloadApp();
  }

  select(id: string | null): void {
    this.selectedId.set(id);
    try {
      if (id) localStorage.setItem(APP_SELECTION_STORAGE_KEY, id);
      else localStorage.removeItem(APP_SELECTION_STORAGE_KEY);
    } catch {
      // Storage unavailable: the choice lasts for this visit only.
    }
  }

  private readStoredSelection(): string | null {
    try {
      return localStorage.getItem(APP_SELECTION_STORAGE_KEY);
    } catch {
      return null;
    }
  }
}
