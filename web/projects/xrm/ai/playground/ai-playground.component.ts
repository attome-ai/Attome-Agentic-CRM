import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { AiActionsService } from '../services/ai-actions.service';

/** One line of the talk. */
interface Said {
  who: 'you' | 'agent' | 'refused';
  text: string;
  /** Which model answered, and how long it took. */
  note?: string;
}

const IDEAS = ['who', 'help', 'limits'] as const;

/** Trying an agent: one message, one answer. Nothing is kept, and the agent can change nothing. */
@Component({
  selector: 'attome-ai-playground',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RecordPickerComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiPlayground.title' | translate" [lead]="'aiPlayground.lead' | translate" />
      @if (any.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (any.value(); as found) {
        @if (found.data.records.length === 0) {
          <base-message kind="empty" icon="las la-robot" [heading]="'aiPlayground.none' | translate" [text]="'aiPlayground.noneText' | translate"><a class="btn btn-primary" routerLink="/xrm/entity/ai_agent/form">{{ 'aiPlayground.add' | translate }}</a></base-message>
        } @else {
          <section class="card talk">
            <div class="with">
              <div class="field">
                <label for="playground-agent">{{ 'aiPlayground.agent' | translate }}</label>
                <xrm-record-picker inputId="playground-agent" testId="playground-agent" entity="ai_agent" required [placeholder]="'aiPlayground.choose' | translate" [(value)]="agent" />
              </div>
              @if (said().length) { <button type="button" class="btn-text" data-clear [disabled]="busy()" (click)="said.set([])">{{ 'aiPlayground.clear' | translate }}</button> }
            </div>
            <div class="lines" role="log" [attr.aria-label]="'aiPlayground.title' | translate" #lines>
              @for (line of said(); track $index) {
                <div class="line" [attr.data-who]="line.who">
                  <p dir="auto">{{ line.text }}</p>
                  @if (line.note) { <small class="hint">{{ line.note }}</small> }
                </div>
              } @empty {
                @if (agent()) {
                  <div class="start">
                    <p>{{ 'aiPlayground.start' | translate: { name: name() } }}</p>
                    <div class="btn-row">@for (one of ideas; track one) { <button type="button" class="btn btn-sm" [attr.data-idea]="one" (click)="message.set(idea(one))">{{ idea(one) }}</button> }</div>
                  </div>
                }
              }
              @if (busy()) { <p class="hint" role="status"><i class="las la-circle-notch spin" aria-hidden="true"></i> {{ 'aiPlayground.writing' | translate }}</p> }
            </div>
            <form (submit)="$event.preventDefault(); send()">
              <textarea rows="2" dir="auto" data-message [attr.aria-label]="'aiPlayground.message' | translate" [placeholder]="'aiPlayground.message' | translate" [disabled]="busy() || !agent()" [value]="message()"
                        (input)="message.set($any($event.target).value)" (keydown.enter)="onEnter($event)"></textarea>
              <button type="submit" class="btn btn-primary" data-send [disabled]="busy() || !agent() || !message().trim()">{{ 'aiPlayground.send' | translate }}</button>
            </form>
          </section>
        }
      } @else { <base-message kind="loading" /> }
    </section>
  `,
  styleUrl: './ai-playground.component.css',
})
export class AiPlaygroundComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly sdk = inject(SdkService);
  private readonly actions = inject(AiActionsService);
  private readonly names = inject(RecordNames);

  protected readonly turn = signal(1);
  /** Whether there is an agent at all; which one is chosen in the picker. */
  protected readonly any = answerTo(() => this.turn(), () => this.sdk.post<{ data: { records: unknown[] } }>('/api/v1/query/execute', { body: { entity: 'ai_agent', page_size: 1 } }));

  protected readonly ideas = IDEAS;
  protected readonly agent = signal<string | null>(null);
  protected readonly name = computed(() => { const id = this.agent(); return (id && this.names.record('ai_agent', id)) || this.lang.translate('aiPlayground.agent'); });
  protected readonly message = signal('');
  protected readonly busy = signal(false);
  protected readonly said = signal<Said[]>([]);
  private readonly lines = viewChild<ElementRef<HTMLElement>>('lines');

  constructor() {
    // The newest line stays in sight.
    effect(() => {
      this.said();
      this.busy();
      const box = this.lines()?.nativeElement;
      if (box) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
    });
  }

  protected idea(one: (typeof IDEAS)[number]): string { return this.lang.translate(`aiPlayground.ideas.${one}`); }

  /** Enter sends, Shift and Enter starts a new line; an Enter that only ends an input method's word does neither. */
  protected onEnter(event: Event): void {
    const key = event as KeyboardEvent;
    if (key.shiftKey || key.isComposing) return;
    key.preventDefault();
    this.send();
  }

  protected send(): void {
    const agent = this.agent();
    const text = this.message().trim();
    if (!agent || !text || this.busy()) return;
    this.say({ who: 'you', text });
    this.message.set('');
    this.busy.set(true);
    const started = performance.now();
    this.actions.invoke('agent.playground_complete', { agent_id: agent, message: text }).subscribe({
      next: outcome => {
        this.busy.set(false);
        if (outcome.status === 'completed') {
          const reply = (outcome.result as { reply?: string } | null)?.reply?.trim();
          this.say({ who: reply ? 'agent' : 'refused', text: reply || this.lang.translate('aiPlayground.empty'), note: this.note(outcome.provenance?.model_id, performance.now() - started) });
        } else {
          this.say({ who: 'refused', text: outcome.status === 'confirmation_required' ? this.lang.translate('aiPlayground.stopped', { reason: outcome.reason }) : this.lang.translate('aiPlayground.approval') });
        }
      },
      error: (err: ApiError) => { this.busy.set(false); this.say({ who: 'refused', text: this.lang.errorText(err) }); },
    });
  }

  private say(line: Said): void { this.said.update(all => [...all, line]); }

  private note(model: string | undefined, ms: number): string {
    const time = this.format.number(Math.round(ms / 100) / 10, { style: 'unit', unit: 'second' });
    return model ? this.lang.translate('aiPlayground.by', { model, time }) : time;
  }
}
