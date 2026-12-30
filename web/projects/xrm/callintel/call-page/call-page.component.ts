import { ChangeDetectionStrategy, Component, ElementRef, Injectable, computed, inject, input, signal, viewChild } from '@angular/core';
import type { Observable } from 'rxjs';
import { AgoPipe, LangService, LocalFormat, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { choiceText } from '@attome/xrm';
import { answerTo } from '@attome/xrm/core/query/data';
import { ACTIVITY } from '@attome/xrm/core/entity/record-activity';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** One finding (`GET /api/v1/callintel/calls/{id}`). */
export interface CallFinding {
  id: string;
  kind: string | null;
  text: string | null;
  start_ms: number | null;
  task_ref: string | null;
}

/** One scorecard answer. */
export interface CallAnswer {
  id: string;
  question_key: string | null;
  /** The question in words, when the scorecard gives any. */
  question: string | null;
  proposed_value: string | null;
  confirmed_value: string | null;
  row_version: number;
}

export interface CallComment {
  id: string;
  at_ms: number | null;
  body: string | null;
  author: string | null;
  created_at: string | null;
}

/** One transcript segment (redacted). */
export interface CallSegment {
  start_ms: number;
  end_ms?: number;
  speaker?: string | null;
  text: string;
}

/** The call page (D22-T8). */
export interface CallPage {
  activity_id: string;
  analysis_id: string;
  status: string | null;
  /** Only for the call's owner and their managers. */
  talk: Record<string, number | null> | null;
  findings: CallFinding[];
  scorecard: CallAnswer[];
  may_confirm: boolean;
  comments: CallComment[];
  transcript: CallSegment[];
}

const BASE = '/api/v1/callintel';

/** The D22-T8 call routes (`crates/engine/attome-callintel/src/analysis/routes.rs`). */
@Injectable({ providedIn: 'root' })
export class CallintelService {
  private readonly sdk = inject(SdkService);

  page(activityId: string): Observable<CallPage> {
    return this.sdk.get<CallPage>(`${BASE}/calls/${activityId}`);
  }

  recording(activityId: string): Observable<{ download_url: string; expires_in_secs: number }> {
    return this.sdk.get(`${BASE}/calls/${activityId}/recording`);
  }

  comment(activityId: string, atMs: number, body: string): Observable<{ comment_id: string }> {
    return this.sdk.post(`${BASE}/calls/${activityId}/comments`, { body: { at_ms: atMs, body } });
  }

  confirm(answerId: string, value: string, rowVersion: number): Observable<unknown> {
    return this.sdk.post(`${BASE}/scorecard-answers/${answerId}/confirm`, {
      body: { value, row_version: rowVersion },
    });
  }

  task(findingId: string): Observable<{ task_id: string }> {
    return this.sdk.post(`${BASE}/findings/${findingId}/task`, { body: {} });
  }
}

/** `mm:ss` of a moment in milliseconds. Pure. */
export function clock(ms: number | null | undefined): string {
  const total = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const s = total % 60;
  return `${Math.floor(total / 60)}:${s.toString().padStart(2, '0')}`;
}

const VALUES = ['yes', 'no', 'unclear'];

/**
 * D22-T12 — a call: its recording, what was said (each line in its own
 * direction), the moments that stood out, the answers of its scorecard, how
 * the talk was shared as a coaching aid when the reader may see it, and
 * comments. Every moment plays the recording from there.
 */
@Component({
  selector: 'xrm-call-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MessageComponent, OutcomeComponent, RecordNameComponent, TranslatePipe],
  template: `
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? '' : asked.error()" (retry)="turn.set(turn() + 1)" />
    } @else if (asked.value(); as call) {
      <base-outcome [work]="work" />
      <base-outcome [work]="fetching" />
      <div class="with-aside">
        <div>
          <section class="card">
            <div class="section-header"><h2>{{ 'callPage.recording' | translate }}</h2></div>
            <audio #player controls data-testid="player" [hidden]="!loaded()"></audio>
            @if (!loaded()) {
              <button type="button" class="btn" data-testid="play" [disabled]="fetching.busy()" (click)="playFrom(0)"><i class="las la-play" aria-hidden="true"></i>{{ 'callPage.play' | translate }}</button>
            }
          </section>
          @if (highlights().length) {
            <section class="card">
              <h2>{{ 'callPage.highlights' | translate }}</h2>
              <ul class="row-list">
                @for (one of highlights(); track one.id) {
                  <li>
                    <button type="button" class="btn-link num" data-testid="highlight" (click)="playFrom(one.start_ms ?? 0)">{{ clock(one.start_ms) }}</button>
                    <span class="row-text"><span dir="auto">{{ one.text }}</span><span class="row-note">{{ 'callPage.kind.' + one.kind | translate }}</span></span>
                    @if (one.task_ref) { <xrm-record-name [entity]="activity" [id]="one.task_ref" link /> }
                    @else if (one.kind === 'next_step') {
                      <button type="button" class="btn btn-sm" data-task [disabled]="work.busy()" (click)="task(one)">{{ 'callPage.makeTask' | translate }}</button>
                    }
                  </li>
                }
              </ul>
            </section>
          }
          <section class="card">
            <h2>{{ 'callPage.transcript' | translate }}</h2>
            <ol class="lines">
              @for (line of call.transcript; track $index) {
                <li data-testid="segment">
                  <button type="button" class="btn-link num" (click)="playFrom(line.start_ms)">{{ clock(line.start_ms) }}</button>
                  <p dir="auto">@if (line.speaker) { <strong>{{ 'callPage.speaker.' + line.speaker | translate }}</strong>&ngsp;}{{ line.text }}</p>
                </li>
              } @empty { <li class="muted">{{ 'callPage.noTranscript' | translate }}</li> }
            </ol>
          </section>
        </div>

        <aside>
          @if (talk().length) {
            <section class="card" data-testid="talk">
              <h2>{{ 'callPage.talk' | translate }}</h2>
              <dl class="facts">
                @for (row of talk(); track row.name) { <dt>{{ 'callPage.metric.' + row.name | translate }}</dt><dd>{{ row.text }}</dd> }
              </dl>
              <p class="hint">{{ 'callPage.coachingAid' | translate }}</p>
            </section>
          }
          @if (call.scorecard.length) {
            <section class="card" data-testid="scorecard">
              <h2>{{ 'callPage.scorecard' | translate }}</h2>
              <ul class="row-list">
                @for (one of call.scorecard; track one.id) {
                  <li>
                    <span class="row-text">
                      <span dir="auto">{{ question(one) }}</span>
                      <span class="row-note">{{ (one.confirmed_value ? 'callPage.confirmed' : 'callPage.proposed') | translate: { value: ('callPage.answer.' + (one.confirmed_value ?? one.proposed_value) | translate) } }}</span>
                      @if (call.may_confirm && !one.confirmed_value) {
                        <span class="btn-row-inline">
                          @for (value of values; track value) {
                            <button type="button" class="btn btn-sm" [attr.data-confirm]="value" [disabled]="work.busy()" (click)="confirm(one, value)">{{ 'callPage.answer.' + value | translate }}</button>
                          }
                        </span>
                      }
                    </span>
                  </li>
                }
              </ul>
            </section>
          }
          <section class="card" data-testid="comments">
            <h2>{{ 'callPage.comments' | translate }}</h2>
            @if (call.comments.length) {
              <ul class="row-list">
                @for (one of call.comments; track one.id) {
                  <li>
                    <button type="button" class="btn-link num" (click)="playFrom(one.at_ms ?? 0)">{{ clock(one.at_ms) }}</button>
                    <span class="row-text"><span dir="auto">{{ one.body }}</span><span class="row-note"><xrm-record-name [id]="one.author" /> · {{ one.created_at | ago }}</span></span>
                  </li>
                }
              </ul>
            }
            <label class="field">
              <span>{{ 'callPage.commentLabel' | translate }}</span>
              <textarea rows="2" dir="auto" data-note [value]="note()" (input)="note.set($any($event.target).value)"></textarea>
            </label>
            <button type="button" class="btn" data-comment [disabled]="!note().trim() || work.busy()" (click)="comment()">{{ 'callPage.comment' | translate }}</button>
          </section>
        </aside>
      </div>
    } @else if (asked.slow()) { <base-message kind="loading" /> }
  `,
  styles: `
    audio { inline-size: 100%; }
    .lines { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; }
    .lines > li { display: flex; align-items: baseline; gap: .75rem; }
    .lines p { flex: 1; min-inline-size: 0; margin: 0; }
  `,
})
export class CallPageComponent {
  private readonly calls = inject(CallintelService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly activityId = input.required<string>();

  protected readonly activity = ACTIVITY;
  protected readonly values = VALUES;
  protected readonly clock = clock;
  protected readonly turn = signal(0);
  protected readonly asked = answerTo(() => ({ id: this.activityId(), turn: this.turn() }), ({ id }) => this.calls.page(id));
  protected readonly work = pageWork(() => this.turn.update(turn => turn + 1));
  protected readonly fetching = pageWork();
  protected readonly note = signal('');
  /** The recording is here: each time it is fetched counts as a playback. */
  protected readonly loaded = signal(false);
  private readonly player = viewChild<ElementRef<HTMLAudioElement>>('player');

  protected readonly highlights = computed(() => (this.asked.value()?.findings ?? []).filter(one => one.start_ms !== null));
  protected readonly talk = computed(() => Object.entries(this.asked.value()?.talk ?? {})
    .flatMap(([name, value]) => (typeof value === 'number' ? [{ name, text: this.measure(name, value) }] : [])));

  constructor() {
    inject(UnsavedWork).watch(() => !!this.note().trim());
  }

  /** A share in percent, a length of time in minutes and seconds, anything else as a number. */
  private measure(name: string, value: number): string {
    if (name.endsWith('_share')) return this.format.percent(value, 0);
    return name.endsWith('_s') ? clock(value * 1000) : this.format.number(Math.round(value));
  }

  protected question({ question, question_key }: CallAnswer): string {
    return question || choiceText(question_key ?? '', null, this.lang.current());
  }

  protected async playFrom(ms: number): Promise<void> {
    const player = this.player()?.nativeElement;
    if (!player) return;
    if (!this.loaded()) {
      const answer = await this.fetching.run(this.calls.recording(this.activityId()), '');
      if (!answer) return;
      player.src = answer.answer.download_url;
      this.loaded.set(true);
    }
    player.currentTime = ms / 1000;
    // A browser may refuse to start by itself: the player is there to press.
    await player.play()?.catch(() => undefined);
  }

  protected async comment(): Promise<void> {
    const at = Math.round((this.player()?.nativeElement.currentTime ?? 0) * 1000);
    if (await this.work.run(this.calls.comment(this.activityId(), at, this.note().trim()), this.lang.translate('callPage.commented'))) this.note.set('');
  }

  protected confirm(one: CallAnswer, value: string): void {
    void this.work.run(this.calls.confirm(one.id, value, one.row_version), '');
  }

  protected task(one: CallFinding): void {
    void this.work.run(this.calls.task(one.id), this.lang.translate('callPage.taskMade'));
  }
}
