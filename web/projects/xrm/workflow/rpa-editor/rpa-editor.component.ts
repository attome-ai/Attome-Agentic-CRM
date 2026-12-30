import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';

import { ROBOT_STEPS, type RobotPart, type RpaStep, describeStep } from './robot-words';

/** What a recorder call answers. */
export interface RecordFrame {
  session: string | null;
  step: RpaStep;
  password: boolean;
  png_base64: string;
}

/** What `rpa.draft_steps` answers. */
export interface DraftedSteps {
  steps: RpaStep[];
  valid: boolean;
  issue: string | null;
}

/** The recorder's view, in the browser service's pixels. */
export const RECORD_VIEW = { width: 1280, height: 800 };

/** Where a click on the shown frame lands in the recorded page. Pure. */
export function framePoint(
  clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (box.width <= 0 || box.height <= 0) return null;
  const x = Math.round((clientX - box.left) * RECORD_VIEW.width / box.width);
  const y = Math.round((clientY - box.top) * RECORD_VIEW.height / box.height);
  if (x < 0 || y < 0 || x >= RECORD_VIEW.width || y >= RECORD_VIEW.height) return null;
  return { x, y };
}

/**
 * M16-T3: the step list of an `integration.rpa` node, written by hand or
 * recorded by showing. The recorder opens a live page in the node's browser
 * service (`/api/v1/admin/integrations/rpa/{system}/record`), shows its
 * screenshot, and turns each click on it, text typed for the last clicked
 * field, and Enter into a step appended to the list. A password field's
 * text is typed into the page but recorded as the secret named `password`.
 * Steps can also be described: `rpa.draft_steps` drafts them, and the
 * person reviews the draft before it joins the list.
 */
@Component({
  selector: 'xrm-rpa-editor',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'with-aside', 'data-testid': 'rpa-editor' },
  template: `
    <div class="field-stack">
      <section class="field-stack">
        <h3>{{ 'rpaEditor.record' | translate }}</h3>
        @if (!system()) {
          <p class="muted">{{ 'rpaEditor.noSystem' | translate }}</p>
        } @else if (!session()) {
          <p class="muted">{{ 'rpaEditor.recordLead' | translate }}</p>
          <form class="field" (submit)="$event.preventDefault(); start(url.value)">
            <label for="rpa-url">{{ 'rpaEditor.url' | translate }}</label>
            <div class="with-buttons"><input #url id="rpa-url" type="url" class="mono-input" dir="ltr" autocomplete="off" placeholder="https://" />
              <button type="submit" class="btn" [disabled]="busy()">{{ 'rpaEditor.start' | translate }}</button></div>
          </form>
        } @else {
          @if (frame(); as src) {
            <button type="button" class="shown" [attr.aria-label]="'rpaEditor.view' | translate" [disabled]="busy()" (click)="clickFrame($event)"><img [src]="src" alt="" width="1280" height="800" /></button>
            <p class="hint">{{ 'rpaEditor.clickHint' | translate }}</p>
          }
          @if (password()) { <p class="notice" data-tone="info" data-testid="rpa-password"><i class="las la-key" aria-hidden="true"></i>{{ 'rpaEditor.passwordNote' | translate }}</p> }
          <form class="field" (submit)="$event.preventDefault(); typeText(text.value); text.value = ''">
            <label for="rpa-text">{{ 'rpaEditor.typeLabel' | translate }}</label>
            <div class="with-buttons"><input #text id="rpa-text" dir="auto" autocomplete="off" [type]="password() ? 'password' : 'text'" />
              <button type="submit" class="btn" [disabled]="busy()">{{ 'rpaEditor.type' | translate }}</button></div>
          </form>
          <div class="btn-row-inline">
            <button type="button" class="btn" [disabled]="busy()" (click)="press('Enter')">{{ 'rpaEditor.pressEnter' | translate }}</button>
            <button type="button" class="btn" (click)="addScreenshot()">{{ 'rpaEditor.screenshot' | translate }}</button>
            <button type="button" class="btn" data-testid="rpa-stop" (click)="stop()">{{ 'rpaEditor.stop' | translate }}</button>
          </div>
        }
      </section>
      <section class="field-stack">
        <h3>{{ 'rpaEditor.describe' | translate }}</h3>
        @if (allowedHosts().length) {
          <form class="field-stack" (submit)="$event.preventDefault(); draft(said.value)">
            <textarea #said dir="auto" rows="2" [attr.aria-label]="'rpaEditor.describe' | translate" [placeholder]="'rpaEditor.describeHint' | translate"></textarea>
            <div><button type="submit" class="btn" [disabled]="busy()">{{ 'rpaEditor.draft' | translate }}</button></div>
          </form>
        } @else { <p class="muted">{{ 'rpaEditor.noHosts' | translate }}</p> }
        @if (proposal(); as drafted) {
          <div class="card field-stack" data-testid="rpa-proposal">
            <ol>@for (step of drafted.steps; track $index) { <li>{{ describe(step) }}</li> }</ol>
            @if (!drafted.valid) { <p class="field-error">{{ drafted.issue || ('rpaEditor.badDraft' | translate) }}</p> }
            <div class="btn-row-inline">
              <button type="button" class="btn-primary" [disabled]="!drafted.valid" (click)="useProposal()">{{ 'rpaEditor.useDraft' | translate }}</button>
              <button type="button" class="btn" (click)="proposal.set(null)">{{ 'rpaEditor.discard' | translate }}</button>
            </div>
          </div>
        }
      </section>
    </div>
    <section class="field-stack">
      <h3>{{ 'rpaEditor.title' | translate }}</h3>
      @if (steps().length) {
        <ol class="row-list card">
          @for (step of steps(); track $index; let i = $index; let last = $last) {
            <li data-testid="rpa-step">
              <div class="row-text">
                <button type="button" class="btn-text" [attr.aria-expanded]="open() === i" [disabled]="!asks(step).length" (click)="open.set(open() === i ? null : i)">{{ i + 1 }}. {{ describe(step) }}</button>
                @if (open() === i) {
                  @for (part of asks(step); track part) {
                    <label class="field"><span>{{ 'rpaEditor.ask.' + part | translate }}</span>
                      <input type="text" autocomplete="off" spellcheck="false" [attr.dir]="part === 'value' ? 'auto' : 'ltr'" [class.mono-input]="part !== 'value'" [attr.data-part]="part" [value]="step[part] ?? ''" (change)="rewrite(i, part, $any($event.target).value)" /></label>
                  }
                }
              </div>
              <button type="button" class="icon-btn icon-btn-small" data-move="up" [disabled]="i === 0" [attr.aria-label]="'canvas.earlier' | translate" (click)="move(i, -1)"><i class="las la-arrow-up" aria-hidden="true"></i></button>
              <button type="button" class="icon-btn icon-btn-small" data-move="down" [disabled]="last" [attr.aria-label]="'canvas.later' | translate" (click)="move(i, 1)"><i class="las la-arrow-down" aria-hidden="true"></i></button>
              <button type="button" class="icon-btn icon-btn-small" data-move="out" [attr.aria-label]="'canvas.remove' | translate" (click)="remove(i)"><i class="las la-times" aria-hidden="true"></i></button>
            </li>
          }
        </ol>
      } @else { <p class="muted">{{ 'rpaEditor.none' | translate }}</p> }
      <label class="field"><span>{{ 'rpaEditor.add' | translate }}</span>
        <select data-testid="rpa-add" (change)="add($any($event.target))">
          <option value="" selected>{{ 'rpaEditor.which' | translate }}</option>
          @for (kind of kinds; track kind) { <option [value]="kind">{{ 'rpaEditor.does.' + kind | translate }}</option> }
        </select>
      </label>
      @if (error(); as words) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ words }}</p> }
    </section>
  `,
  styles: [`
    .row-text .field { margin-block-start: .5rem; }
    .shown { inline-size: 100%; padding: 0; overflow: hidden; border: 1px solid var(--color-border); border-radius: var(--radius); background: none; cursor: crosshair; }
    .shown img { display: block; inline-size: 100%; block-size: auto; }
    ol:not([class]) { margin: 0; padding-inline-start: 1.25rem; }
  `],
})
export class RpaEditorComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  /** The integration system of the node's browser service. */
  readonly system = input('');
  readonly allowedHosts = input<string[]>([]);
  readonly steps = input<RpaStep[]>([]);
  readonly stepsChange = output<RpaStep[]>();

  protected readonly kinds = Object.keys(ROBOT_STEPS);
  /** The step whose details are open. */
  protected readonly open = signal<number | null>(null);

  readonly session = signal<string | null>(null);
  /** The recorded page's last screenshot, as a data URL. */
  readonly frame = signal<string | null>(null);
  readonly password = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Steps drafted from a description, waiting for the person's review. */
  readonly proposal = signal<DraftedSteps | null>(null);

  protected describe(step: RpaStep): string { return describeStep(this.lang, step); }
  protected asks(step: RpaStep): readonly RobotPart[] { return ROBOT_STEPS[step.kind] ?? []; }

  protected add(select: HTMLSelectElement): void {
    const kind = select.value;
    select.value = '';
    if (!kind) return;
    this.open.set(ROBOT_STEPS[kind].length ? this.steps().length : null);
    this.stepsChange.emit([...this.steps(), { kind }]);
  }

  protected rewrite(at: number, part: RobotPart, value: string): void {
    this.stepsChange.emit(this.steps().map((step, i) => (i === at ? { ...step, [part]: value.trim() } : step)));
  }

  private base(): string {
    return `/api/v1/admin/integrations/rpa/${encodeURIComponent(this.system())}/record`;
  }

  private show(frame: RecordFrame): void {
    this.frame.set(`data:image/png;base64,${frame.png_base64}`);
    this.password.set(frame.password);
    this.stepsChange.emit([...this.steps(), frame.step]);
  }

  start(url: string): void {
    if (!url.trim()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<RecordFrame>(this.base(), { body: { url: url.trim(), allowed_hosts: this.allowedHosts() } })
      .subscribe({
        next: f => { this.busy.set(false); this.session.set(f.session); this.show(f); },
        error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
      });
  }

  /** A click on the shown page (keyboard activations carry no point). */
  clickFrame(event: MouseEvent): void {
    if (event.detail === 0) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const point = framePoint(event.clientX, event.clientY, box);
    if (point) this.act({ action: 'click', ...point });
  }

  typeText(text: string): void {
    if (text === '') return;
    this.act({ action: 'type', text });
  }

  press(key: string): void {
    this.act({ action: 'press', key });
  }

  addScreenshot(): void {
    this.stepsChange.emit([...this.steps(), { kind: 'screenshot' }]);
  }

  stop(): void {
    const session = this.session();
    this.session.set(null);
    this.frame.set(null);
    this.password.set(false);
    if (!session) return;
    this.sdk.delete(`${this.base()}/${session}`).subscribe({
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  remove(index: number): void {
    this.open.set(null);
    this.stepsChange.emit(this.steps().filter((_, i) => i !== index));
  }

  move(index: number, delta: number): void {
    const steps = [...this.steps()];
    const to = index + delta;
    if (to < 0 || to >= steps.length) return;
    [steps[index], steps[to]] = [steps[to], steps[index]];
    if (this.open() !== null) this.open.set(null);
    this.stepsChange.emit(steps);
  }

  /**
   * Asks `rpa.draft_steps` to draft steps from a description
   * (`POST /api/v1/actions/rpa.draft_steps/invoke`); nothing is used until
   * the person takes the draft.
   */
  draft(description: string): void {
    if (!description.trim()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ status: string; result?: DraftedSteps }>(
      '/api/v1/actions/rpa.draft_steps/invoke',
      { body: { args: { description: description.trim(), allowed_hosts: this.allowedHosts() } } },
    ).subscribe({
      next: outcome => {
        this.busy.set(false);
        if (outcome.status === 'completed' && outcome.result) this.proposal.set(outcome.result);
        else this.error.set(this.lang.translate('rpaEditor.noDraft'));
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  /** Appends the reviewed draft to the steps. */
  useProposal(): void {
    const p = this.proposal();
    if (!p?.valid) return;
    this.stepsChange.emit([...this.steps(), ...p.steps]);
    this.proposal.set(null);
  }

  private act(body: Record<string, unknown>): void {
    const session = this.session();
    if (!session) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<RecordFrame>(`${this.base()}/${session}`, { body }).subscribe({
      next: f => { this.busy.set(false); this.show(f); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
