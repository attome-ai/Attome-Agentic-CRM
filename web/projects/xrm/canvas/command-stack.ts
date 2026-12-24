import { Signal, WritableSignal, computed, signal } from '@angular/core';

import { EditCommand, applyCommand, inverseOf } from './commands';

/** One thing a person did: its commands in order, and those that take it back. */
interface Step { commands: readonly EditCommand[]; inverses: readonly EditCommand[]; }

/**
 * Y14-T1: one document under edit, with unlimited undo and redo. Every
 * change is an edit command, so what was done since the last save is the
 * command list the server takes (`POST /api/v1/admin/model/{kind}/{id}/commands`):
 * undoing a step adds its inverse, never rewrites history already sent.
 */
export class CommandStack<T> {
  private readonly current: WritableSignal<T>;
  private readonly done = signal<Step[]>([]);
  private readonly undone = signal<Step[]>([]);
  /** Commands applied since the last save, in order (undos included as their inverses). */
  private readonly unsaved = signal<EditCommand[]>([]);

  readonly doc: Signal<T>;
  readonly canUndo = computed(() => this.done().length > 0);
  readonly canRedo = computed(() => this.undone().length > 0);
  readonly dirty = computed(() => this.unsaved().length > 0);
  /** Whether the last step is a value still being typed. */
  private typing = false;

  constructor(initial: T) {
    this.current = signal<T>(initial);
    this.doc = this.current.asReadonly();
  }

  /**
   * Applies a command, or several that belong together and are taken back
   * together; what does not apply is refused and nothing changes. While a
   * value is `typing`, each letter replaces the one step, so undo takes the
   * whole word back (`endTyping` closes it).
   */
  exec(change: EditCommand | readonly EditCommand[], typing = false): boolean {
    const commands = [change].flat() as EditCommand[];
    const inverses: EditCommand[] = [];
    let after = this.current();
    try {
      for (const command of commands) {
        inverses.unshift(inverseOf(after, command));
        after = applyCommand(after, command);
      }
    } catch {
      return false;
    }
    this.current.set(after);
    const last = this.done().at(-1);
    if (typing && this.typing && last && sameTarget(last.commands, commands)) {
      const [was] = last.commands;
      this.done.update(d => [...d.slice(0, -1), { commands, inverses: last.inverses }]);
      this.unsaved.update(u => (u.at(-1) === was ? [...u.slice(0, -1), ...commands] : [...u, ...commands]));
    } else {
      this.done.update(d => [...d, { commands, inverses }]);
      this.unsaved.update(u => [...u, ...commands]);
    }
    this.undone.set([]);
    this.typing = typing;
    return true;
  }

  /** The value being typed is finished: the next one is a step of its own. */
  endTyping(): void {
    this.typing = false;
  }

  undo(): boolean {
    const step = this.done().at(-1);
    if (!step) return false;
    this.current.set(applied(this.current(), step.inverses));
    this.done.update(d => d.slice(0, -1));
    this.undone.update(u => [...u, step]);
    this.unsaved.update(u => [...u, ...step.inverses]);
    this.typing = false;
    return true;
  }

  redo(): boolean {
    const step = this.undone().at(-1);
    if (!step) return false;
    this.current.set(applied(this.current(), step.commands));
    this.undone.update(u => u.slice(0, -1));
    this.done.update(d => [...d, step]);
    this.unsaved.update(u => [...u, ...step.commands]);
    this.typing = false;
    return true;
  }

  /** The commands to send, and they count as saved from now on. */
  takeUnsaved(): EditCommand[] {
    const out = this.unsaved();
    this.unsaved.set([]);
    return out;
  }

  /** What a save has to send, in order. Nothing counts as saved until `saved` says so. */
  pending(): readonly EditCommand[] {
    // What is typed from here on is a command of its own, not a change to one being sent.
    this.typing = false;
    return this.unsaved();
  }

  /** The server took the first `count` of them; what was changed meanwhile is still to be sent. */
  saved(count: number): void {
    this.unsaved.update(u => u.slice(count));
    this.typing = false;
  }

  /** Starts over from a document the server returned. */
  reset(doc: T): void {
    this.current.set(doc);
    this.done.set([]);
    this.undone.set([]);
    this.unsaved.set([]);
    this.typing = false;
  }
}

function applied<T>(doc: T, commands: readonly EditCommand[]): T {
  return commands.reduce((now, command) => applyCommand(now, command), doc);
}

/** Whether two steps each set the one same value. */
function sameTarget([a, ...more]: readonly EditCommand[], [b, ...others]: readonly EditCommand[]): boolean {
  return !more.length && !others.length && a.op === 'set' && b.op === 'set' && a.path === b.path;
}
