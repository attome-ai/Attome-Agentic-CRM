import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';

import { ATTOME_CONFIG } from './config';
import { ProductName } from './product-name';
import { SdkService } from './sdk.service';
import { ThemeService } from './theme.service';

/** `settings_admin::PublicBranding`. */
export interface Branding {
  variables: Record<string, string>;
  hide_vendor_name: boolean;
  app_name?: string | null;
  font_latin?: string | null;
  font_arabic?: string | null;
  font_latin_url?: string | null;
  font_arabic_url?: string | null;
  logo_url?: string | null;
  logo_dark_url?: string | null;
  favicon_url?: string | null;
}

/** What stands for a name where there is no logo: "Najd Cooling" is NC, "Attome" AT. */
export function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2)).toUpperCase();
}

/**
 * B13-T8: fetches the published brand and hands its colours to
 * `ThemeService`. Before sign-in it asks `/api/v1/branding/public` (the
 * deployment's and the domain's theme); once signed in, `/api/v1/branding/me`
 * adds the caller's app and business unit. A failure leaves the product's own
 * colours in place.
 */
@Injectable({ providedIn: 'root' })
export class BrandService {
  private readonly sdk = inject(SdkService);
  private readonly theme = inject(ThemeService);
  private readonly product = inject(ProductName);
  private readonly doc = inject(DOCUMENT);
  private readonly config = inject(ATTOME_CONFIG);
  /** The last brand applied. */
  readonly current = signal<Branding | null>(null);
  /** The company's own name for the app, else the product's. */
  readonly name = computed(() => this.current()?.app_name || this.product.name());
  /** The logo for the light or dark page it stands on; null when there is none. */
  readonly logo = computed(() => {
    const brand = this.current();
    const url = (this.theme.isDark() && brand?.logo_dark_url) || brand?.logo_url;
    return url ? `${this.config.apiUrl}${url}` : null;
  });

  loadPublic(): void {
    this.load('/api/v1/branding/public');
  }

  /** `app` is the app being shown, when it has its own theme. */
  loadMine(app?: string): void {
    this.load('/api/v1/branding/me', app ? { app } : undefined);
  }

  private load(path: string, query?: Record<string, string>): void {
    (query ? this.sdk.get<Branding>(path, { query }) : this.sdk.get<Branding>(path)).subscribe({
      next: brand => {
        this.current.set(brand);
        this.theme.setBrand(brand.variables);
        this.product.instead.set((brand.hide_vendor_name && brand.app_name) || null);
        this.loadFont(brand.font_latin, brand.font_latin_url);
        this.loadFont(brand.font_arabic, brand.font_arabic_url);
        if (brand.favicon_url) this.setFavicon(`${this.config.apiUrl}${brand.favicon_url}`);
        if (brand.app_name) this.doc.title = brand.app_name;
      },
      error: () => undefined,
    });
  }

  /** The company's own font file under the name its theme gives it; without one the font has to be on the reader's computer. */
  private loadFont(name: string | null | undefined, url: string | null | undefined): void {
    if (!name || !url || typeof FontFace === 'undefined') return;
    const font = new FontFace(name, `url("${this.config.apiUrl}${url}")`, { display: 'swap' });
    this.doc.fonts.add(font);
  }

  private setFavicon(href: string): void {
    let link = this.doc.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = this.doc.createElement('link');
      link.rel = 'icon';
      this.doc.head.appendChild(link);
    }
    link.href = href;
  }
}
