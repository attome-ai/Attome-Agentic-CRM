import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, SdkService, TranslatePipe, UnsavedWork, newId } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { designError } from '@attome/xrm/canvas';
import { humanise } from '@attome/xrm/core/admin/data';
import { AnyRecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { forkJoin, map, of, switchMap, tap } from 'rxjs';

import { ModelService } from '../model.service';
import { type OverrideDraft, emptyOverride, overrideCommands, overrideFromDoc } from './override';

/** One prompt the product comes with (`GET /api/v1/admin/ai/prompts`). */
export interface ShippedPrompt {
  action_id: string;
  version: string;
  text: string;
}

/** A prompt's own texts, and whether they are in use. */
interface Own extends OverrideDraft { used: boolean }

interface PromptRow { id: string; name: string; version: string; state: 'own' | 'waiting' | 'shipped'; share: number }

/** The one prompt the server can show as the model gets it, without asking the model. */
const TRIED = 'record.summarize';

/**
 * N10-T4: the instructions the product gives the AI model for each job, and
 * the deployment's own texts that follow them. Saving puts the texts in use,
 * for everybody or for a share of the people first.
 */
@Component({
  selector: 'xrm-prompt-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnyRecordPickerComponent, CellDirective, DataTableComponent, ModalComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  templateUrl: './prompt-editor.component.html',
  styles: `
    pre { max-block-size: 20rem; margin: .5rem 0 0; padding: .75rem; overflow: auto; border-radius: var(--radius); background: var(--color-surface-muted); font: inherit; font-size: var(--text-label); white-space: pre-wrap; overflow-wrap: anywhere; }
    .share { max-inline-size: 7rem; }
    .section-header { margin: 0; }
  `,
})
export class PromptEditorComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly model = inject(ModelService);
  private readonly dialog = inject(DialogService);

  readonly prompts = signal<readonly ShippedPrompt[] | null>(null);
  readonly error = signal<string | null>(null);
  /** The deployment's own texts, by the prompt they follow. */
  readonly own = signal<Readonly<Record<string, Own>>>({});
  readonly rows = computed<PromptRow[] | null>(() => this.prompts()?.map(prompt => {
    const own = this.own()[prompt.action_id];
    return {
      id: prompt.action_id, name: this.nameOf(prompt.action_id), version: prompt.version, share: own?.share ?? 100,
      state: !own ? 'shipped' : !own.used ? 'waiting' : own.sections.length ? 'own' : 'shipped',
    };
  }) ?? null);
  readonly columns = computed<DataColumn<PromptRow>[]>(() => [
    { key: 'name', label: this.lang.translate('promptEditor.job') },
    { key: 'state', label: this.lang.translate('promptEditor.texts'), sortable: false },
    { key: 'version', label: this.lang.translate('promptEditor.version'), kind: 'code', wideOnly: true },
  ]);

  readonly open = signal<ShippedPrompt | null>(null);
  readonly draft = signal<OverrideDraft>(emptyOverride());
  private readonly before = signal('');
  readonly changed = computed(() => this.open() !== null && JSON.stringify(this.draft()) !== this.before());
  /** Its texts are kept, but not in use. */
  readonly waiting = computed(() => this.own()[this.open()?.action_id ?? '']?.used === false);
  readonly saving = signal(false);
  readonly problem = signal<string | null>(null);
  readonly done = signal<string | null>(null);

  readonly canTry = computed(() => this.open()?.action_id === TRIED);
  readonly record = signal<RecordRef | null>(null);
  readonly trying = signal(false);
  readonly preview = signal<readonly { role: string; content: string }[]>([]);

  constructor() {
    inject(UnsavedWork).watch(() => this.changed());
    this.load();
  }

  load(): void {
    this.error.set(null);
    forkJoin({
      prompts: this.sdk.get<{ items: ShippedPrompt[] }>('/api/v1/admin/ai/prompts').pipe(map(page => page.items)),
      own: this.model.all('prompt_override').pipe(switchMap(all => all.length
        ? forkJoin(all.map(one => this.model.object('prompt_override', one.id).pipe(map(object => ({ object, used: object.state === 'published' })))))
        : of([]))),
    }).subscribe({
      next: ({ prompts, own }) => {
        this.own.set(Object.fromEntries(own.flatMap(({ object, used }) => {
          const prompt = (object.doc as { prompt?: unknown } | null)?.prompt;
          return typeof prompt === 'string' ? [[prompt, { ...overrideFromDoc(object.id, object.content_hash, object.doc), used }] as const] : [];
        })));
        this.prompts.set(prompts);
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** What a prompt is for, in words. */
  protected nameOf(prompt: string): string {
    if (!prompt) return '';
    const key = `promptEditor.names.${prompt}`;
    const name = this.lang.translate(key);
    return name === key ? humanise(prompt) : name;
  }

  show(id: string): void {
    const own = this.own()[id];
    this.open.set(this.prompts()?.find(prompt => prompt.action_id === id) ?? null);
    this.take(own ? { id: own.id, baseHash: own.baseHash, sections: own.sections, share: own.share } : emptyOverride());
    this.problem.set(null);
    this.done.set(null);
    this.record.set(null);
    this.preview.set([]);
  }

  private take(draft: OverrideDraft): void {
    this.draft.set(draft);
    this.before.set(JSON.stringify(draft));
  }

  async close(): Promise<void> {
    const leave = !this.changed() || await this.dialog.confirm({
      title: this.lang.translate('xrmForm.unsaved'), message: this.lang.translate('xrmForm.unsavedText'),
      confirmText: this.lang.translate('xrmForm.leave'), cancelText: this.lang.translate('xrmForm.stay'), variant: 'warning',
    });
    if (leave) this.open.set(null);
  }

  add(): void {
    const taken = new Set(this.draft().sections.map(one => one.name));
    let n = taken.size + 1;
    const name = (): string => this.lang.translate('promptEditor.text', { n });
    while (taken.has(name())) n++;
    this.draft.update(draft => ({ ...draft, sections: [...draft.sections, { name: name(), text: '' }] }));
  }

  write(index: number, text: string): void {
    this.draft.update(draft => ({ ...draft, sections: draft.sections.map((one, at) => (at === index ? { ...one, text } : one)) }));
  }

  remove(index: number): void {
    this.draft.update(draft => ({ ...draft, sections: draft.sections.filter((_, at) => at !== index) }));
  }

  setShare(share: number): void {
    if (Number.isFinite(share)) this.draft.update(draft => ({ ...draft, share }));
  }

  save(): void {
    const prompt = this.open();
    if (!prompt || this.saving()) return;
    const id = this.draft().id ?? newId();
    const sent = this.draft();
    this.saving.set(true);
    this.problem.set(null);
    this.model.saveDraft('prompt_override', id, sent.baseHash, sent.id ? null : `override ${prompt.action_id}`, overrideCommands(prompt.action_id, sent)).pipe(
      tap(saved => this.keep(prompt.action_id, { ...sent, id, baseHash: saved.content_hash, used: false })),
      switchMap(() => this.model.publish('prompt_override', id)),
    ).subscribe({
      next: () => {
        this.saving.set(false);
        this.own.update(own => ({ ...own, [prompt.action_id]: { ...own[prompt.action_id], used: true } }));
        this.done.set(this.nameOf(prompt.action_id));
        this.open.set(null);
      },
      error: (e: ApiError) => {
        this.saving.set(false);
        this.problem.set(designError(this.lang, e));
      },
    });
  }

  /** The texts are kept: a publish that fails after this leaves them, and the next save starts from them. */
  private keep(prompt: string, own: Own): void {
    this.own.update(all => ({ ...all, [prompt]: own }));
    this.take({ id: own.id, baseHash: own.baseHash, sections: own.sections, share: own.share });
  }

  tryOn(): void {
    const record = this.record();
    if (!record) return;
    this.trying.set(true);
    this.problem.set(null);
    this.preview.set([]);
    this.sdk.post<{ messages: { role: string; content: string }[] }>('/api/v1/admin/ai/preview/summary', { body: { entity: record.entity, record_id: record.id } }).subscribe({
      next: answer => { this.trying.set(false); this.preview.set(answer.messages); },
      error: (e: ApiError) => { this.trying.set(false); this.problem.set(this.lang.errorText(e)); },
    });
  }
}
