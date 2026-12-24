import { Injectable, signal } from '@angular/core';

/** One command the command palette (Ctrl+K) offers. */
export interface PaletteCommand {
  /** Stable id; the palette ranks commands by how often each id is used. */
  id: string;
  /** The translation key of its name. */
  labelKey: string;
  /** A Line Awesome class, for example `las la-save`. */
  icon?: string;
  /** True for the open page's own commands (a record's actions): listed first. */
  context?: boolean;
  run: () => void;
}

/**
 * B10-T1: the app's one search (Ctrl+K), as any page can reach it: the
 * commands it offers right now, and whether it is open. A page registers its
 * own commands while it is open and removes them on leaving, so the open
 * record's actions come first.
 */
@Injectable({ providedIn: 'root' })
export class CommandRegistry {
  private readonly list = signal<readonly PaletteCommand[]>([]);
  readonly commands = this.list.asReadonly();

  private readonly asked = signal<string | null>(null);
  /** The text the search opened with; null while it is closed. */
  readonly palette = this.asked.asReadonly();

  openPalette(text = ''): void {
    this.asked.set(text);
  }

  closePalette(): void {
    this.asked.set(null);
  }

  /** Adds commands; returns the function that removes them again. */
  register(...commands: PaletteCommand[]): () => void {
    this.list.update(current => [...current, ...commands]);
    return () => this.list.update(current => current.filter(c => !commands.includes(c)));
  }
}
