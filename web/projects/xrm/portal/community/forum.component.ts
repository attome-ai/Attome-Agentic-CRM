import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, map, of, switchMap, tap } from 'rxjs';

import { type ForumCategory, ForumService, type ModerationStatus, type PortalRecord } from './forum.service';

/** What a moderator looks at, or refused. */
interface Moderated {
  moderation_status?: ModerationStatus | null;
}

/** Rejected items are never shown; the rest in a stable order. Pure. */
export function visibleItems<T extends Moderated>(items: readonly PortalRecord<T>[]): PortalRecord<T>[] {
  return items.filter(i => i.data.moderation_status !== 'rejected');
}

/**
 * G13-T2 — a portal's community (`/p/:keyword/community`): its categories in
 * their order, a category's discussions (pinned first) or ideas (most voted
 * first), and one discussion with its replies, the accepted answer first and
 * marked. A person can start a discussion, reply, propose an idea and vote.
 * Everything goes through the portal's record API under the user's portal
 * role; what waits for a moderator (a link or a blocked term, the pack's
 * rules) is shown to its author as waiting, and rejected items are left out.
 * What is open stands in the address, so it can be shared and gone back from.
 */
@Component({
  selector: 'xrm-portal-forum',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'forum' },
  template: `
    <base-page-header [heading]="'portalCommunity.title' | translate" [lead]="'portalCommunity.lead' | translate">
      @if (category() && !threadId()) {
        <button type="button" class="btn-primary" data-testid="forum-write" (click)="begin()">
          <i class="las la-plus" aria-hidden="true"></i>{{ (onIdeas() ? 'portalCommunity.newIdea' : 'portalCommunity.newThread') | translate }}
        </button>
      }
    </base-page-header>
    @if (notice(); as said) { <p class="notice" data-tone="good" role="status" data-testid="forum-notice"><i class="las la-check-circle" aria-hidden="true"></i>{{ said | translate }}</p> }
    @if (error(); as text) { <p class="notice" data-tone="danger" role="alert" data-testid="forum-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

    @if (allCategories.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="again()" /></div>
    } @else if (!allCategories.value()) {
      <div class="card"><base-message kind="loading" [rows]="5" /></div>
    } @else if (!categories().length) {
      <div class="card"><base-message kind="empty" icon="las la-comments" [heading]="'portalCommunity.noCategories' | translate" [text]="'portalCommunity.noCategoriesText' | translate" /></div>
    } @else {
      <div [class.with-list]="categories().length > 1">
        @if (categories().length > 1) {
          <nav class="card" [attr.aria-label]="'portalCommunity.categories' | translate">
            <ul class="pick-list">
              @for (one of categories(); track one.id) {
                <li><button type="button" data-testid="forum-category" [attr.data-id]="one.id" [attr.aria-current]="one.id === category()?.id" (click)="go({ category: one.id, thread: null })">
                  <span dir="auto">{{ nameOf(one) }}</span>
                  @if (one.data.description; as about) { <span class="row-note" dir="auto">{{ about }}</span> }
                </button></li>
              }
            </ul>
          </nav>
        }
        <div class="page-stack">
          @if (threadId()) {
            <div><button type="button" class="btn-text" data-testid="forum-back" (click)="go({ thread: null })"><i class="las la-arrow-left flip-rtl" aria-hidden="true"></i>{{ 'portalCommunity.back' | translate }}</button></div>
            @if (thread.problem()?.status === 404) {
              <div class="card"><base-message kind="empty" icon="las la-comments" [heading]="'portalCommunity.noThread' | translate" [text]="'portalCommunity.noThreadText' | translate" /></div>
            } @else if (thread.error(); as text) {
              <div class="card"><base-message kind="error" [text]="text" (retry)="again()" /></div>
            } @else if (!thread.value()) {
              <div class="card"><base-message kind="loading" [rows]="4" /></div>
            } @else {
              @let opened = thread.value()!;
              <article class="card" data-testid="forum-thread">
                <div class="section-header"><h2 dir="auto">{{ opened.data.title }}</h2><base-status [state]="opened.data.status ?? 'open'" /></div>
                <p class="row-note">{{ byline(opened) }}</p>
                @if (opened.data.moderation_status === 'pending') { <span class="badge" data-tone="warning">{{ 'portalCommunity.pending' | translate }}</span> }
                <p class="said" dir="auto">{{ opened.data.body }}</p>
              </article>
              <h2>{{ 'portalCommunity.replies' | translate: { count: posts().length, n: format.number(posts().length) } }}</h2>
              @if (allPosts.error(); as text) {
                <div class="card"><base-message kind="error" [text]="text" (retry)="again()" /></div>
              } @else {
                @if (allPosts.value()?.more) { <div><button type="button" class="btn btn-sm" (click)="more()">{{ 'portalCommunity.earlier' | translate }}</button></div> }
                <ol class="answers">
                  @for (post of posts(); track post.id) {
                    <li class="card" data-testid="forum-post" [attr.data-id]="post.id" [attr.data-accepted]="post.id === opened.data.accepted_post_ref || null">
                      <div class="section-header">
                        <span class="row-note">{{ byline(post) }}</span>
                        <span class="actions">
                          @if (post.id === opened.data.accepted_post_ref) { <span class="badge" data-tone="good" data-testid="forum-accepted"><i class="las la-check" aria-hidden="true"></i>{{ 'portalCommunity.accepted' | translate }}</span> }
                          @if (post.data.is_staff) { <span class="badge" data-tone="accent">{{ 'portalCommunity.staff' | translate }}</span> }
                          @if (post.data.moderation_status === 'pending') { <span class="badge" data-tone="warning">{{ 'portalCommunity.pending' | translate }}</span> }
                        </span>
                      </div>
                      <p class="said" dir="auto">{{ post.data.body }}</p>
                      <div class="actions">
                        <button type="button" class="icon-btn" data-testid="forum-vote-up" [attr.aria-label]="'portalCommunity.voteUp' | translate" [disabled]="voted().has(post.id)" (click)="vote({ post: post.id }, 1)"><i class="las la-thumbs-up" aria-hidden="true"></i></button>
                        <span [attr.aria-label]="'portalCommunity.votes' | translate: { n: format.number(post.data.votes ?? 0) }">{{ format.number(post.data.votes ?? 0) }}</span>
                        <button type="button" class="icon-btn" data-testid="forum-vote-down" [attr.aria-label]="'portalCommunity.voteDown' | translate" [disabled]="voted().has(post.id)" (click)="vote({ post: post.id }, -1)"><i class="las la-thumbs-down" aria-hidden="true"></i></button>
                      </div>
                    </li>
                  }
                </ol>
              }
              @if (opened.data.status === 'closed') {
                <p class="notice"><i class="las la-lock" aria-hidden="true"></i>{{ 'portalCommunity.closed' | translate }}</p>
              } @else {
                <form class="card field-stack" (submit)="$event.preventDefault(); reply()">
                  <label class="field"><span>{{ 'portalCommunity.reply' | translate }}</span>
                    <textarea rows="4" maxlength="10000" dir="auto" data-testid="forum-reply-body" [value]="answer()" (input)="answer.set($any($event.target).value)"></textarea>
                  </label>
                  <div><button type="submit" class="btn-primary" data-testid="forum-reply" [disabled]="busy() || !answer().trim()">{{ 'portalCommunity.send' | translate }}</button></div>
                </form>
              }
            }
          } @else {
            <div role="tablist" [attr.aria-label]="nameOf(category()!)">
              <button type="button" role="tab" data-testid="forum-tab-threads" [attr.aria-selected]="!onIdeas()" (click)="go({ show: null })">{{ 'portalCommunity.threads' | translate }}</button>
              <button type="button" role="tab" data-testid="forum-tab-ideas" [attr.aria-selected]="onIdeas()" (click)="go({ show: 'ideas' })">{{ 'portalCommunity.ideas' | translate }}</button>
            </div>
            <section class="card">
              @if (list().error(); as text) {
                <base-message kind="error" [text]="text" (retry)="again()" />
              } @else if (!list().value()) {
                <base-message kind="loading" [rows]="5" />
              } @else if (onIdeas() && ideas().length) {
                <ul class="row-list">
                  @for (idea of ideas(); track idea.id) {
                    <li data-testid="forum-idea" [attr.data-id]="idea.id">
                      <button type="button" class="btn" data-testid="forum-vote-idea" [attr.aria-label]="'portalCommunity.voteIdea' | translate: { n: format.number(idea.data.votes ?? 0) }"
                              [disabled]="voted().has(idea.id)" (click)="vote({ idea: idea.id }, 1)"><i class="las la-arrow-up" aria-hidden="true"></i>{{ format.number(idea.data.votes ?? 0) }}</button>
                      <div class="row-text">
                        <span dir="auto">{{ idea.data.title }}</span>
                        <span class="row-note">{{ byline(idea) }}</span>
                        @if (idea.data.description) { <p class="said" dir="auto">{{ idea.data.description }}</p> }
                        @if (idea.data.staff_response) { <p class="said ours" dir="auto"><strong>{{ 'portalCommunity.ours' | translate }}</strong> {{ idea.data.staff_response }}</p> }
                      </div>
                      @if (idea.data.moderation_status === 'pending') { <span class="badge" data-tone="warning">{{ 'portalCommunity.pending' | translate }}</span> }
                      <base-status [state]="idea.data.status ?? 'new'" />
                    </li>
                  }
                </ul>
              } @else if (!onIdeas() && threads().length) {
                <ul class="row-list">
                  @for (one of threads(); track one.id) {
                    <li data-testid="forum-thread-row" [attr.data-id]="one.id">
                      <div class="row-text">
                        <button type="button" class="btn-link" dir="auto" (click)="go({ thread: one.id })">{{ one.data.title }}</button>
                        <span class="row-note">{{ byline(one, one.data.replies) }}</span>
                      </div>
                      @if (one.data.is_pinned) { <span class="badge" data-tone="accent"><i class="las la-thumbtack" aria-hidden="true"></i>{{ 'portalCommunity.pinned' | translate }}</span> }
                      @if (one.data.moderation_status === 'pending') { <span class="badge" data-tone="warning">{{ 'portalCommunity.pending' | translate }}</span> }
                      <base-status [state]="one.data.status ?? 'open'" />
                    </li>
                  }
                </ul>
              } @else if (onIdeas()) {
                <base-message kind="empty" icon="las la-lightbulb" [heading]="'portalCommunity.noIdeas' | translate" [text]="'portalCommunity.noIdeasText' | translate" />
              } @else {
                <base-message kind="empty" icon="las la-comments" [heading]="'portalCommunity.noThreads' | translate" [text]="'portalCommunity.noThreadsText' | translate" />
              }
            </section>
            @if (list().value()?.more) { <div><button type="button" class="btn" data-testid="forum-more" (click)="more()">{{ 'portalCommunity.more' | translate }}</button></div> }
          }
        </div>
      </div>
    }

    <base-modal testId="forum-new" [open]="writing()" [heading]="(onIdeas() ? 'portalCommunity.newIdea' : 'portalCommunity.newThread') | translate" (closed)="writing.set(false)">
      <form id="forum-form" class="field-stack" (submit)="$event.preventDefault(); post()">
        <label class="field"><span>{{ (onIdeas() ? 'portalCommunity.ideaTitle' : 'portalCommunity.threadTitle') | translate }}</span>
          <input required maxlength="200" dir="auto" data-testid="forum-new-title" [value]="title()" (input)="title.set($any($event.target).value)" />
        </label>
        <label class="field"><span>{{ (onIdeas() ? 'portalCommunity.ideaBody' : 'portalCommunity.threadBody') | translate }}</span>
          <textarea rows="6" maxlength="10000" dir="auto" data-testid="forum-new-body" [required]="!onIdeas()" [value]="body()" (input)="body.set($any($event.target).value)"></textarea>
        </label>
        @if (refused(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <button modalActions type="button" class="btn" (click)="writing.set(false)">{{ 'work.keep' | translate }}</button>
      <button modalActions type="submit" form="forum-form" class="btn-primary" data-testid="forum-new-send" [disabled]="busy()">{{ 'portalCommunity.post' | translate }}</button>
    </base-modal>
  `,
  styles: `
    h2 { margin: 0; }
    .page-stack > h2 { font-size: var(--text-section); }
    .answers { display: grid; gap: .75rem; margin: 0; padding: 0; list-style: none; }
    .answers > [data-accepted] { border-color: var(--color-success); }
    .said { max-inline-size: 72ch; margin: .5rem 0; font-weight: 400; white-space: pre-line; }
    .ours { padding-inline-start: .75rem; border-inline-start: 2px solid var(--color-accent); }
    li > .btn { flex: none; align-self: flex-start; }
  `,
})
export class ForumComponent {
  private readonly forum = inject(ForumService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  /** The portal's keyword. */
  readonly keyword = input.required<string>();
  /** The person's session has ended. */
  readonly signedOut = output<void>();

  private readonly address = toSignal(this.route.queryParamMap);
  protected readonly threadId = computed(() => this.address()?.get('thread') || null);
  protected readonly onIdeas = computed(() => this.address()?.get('show') === 'ideas');

  private readonly turn = signal(0);
  protected readonly allCategories = answerTo(() => (this.turn(), this.keyword()), keyword => this.asMember(this.forum.categories(keyword)));
  /** The categories shown in the portal, in their order. */
  protected readonly categories = computed(() => (this.allCategories.value() ?? [])
    .filter(one => one.data.is_portal_visible !== false)
    .sort((a, b) => (a.data.sort_order ?? 0) - (b.data.sort_order ?? 0)));
  protected readonly category = computed(() => {
    const wanted = this.address()?.get('category');
    return this.categories().find(one => one.id === wanted) ?? this.categories().at(0) ?? null;
  });

  /** How far the open list was read. */
  private readonly pages = linkedSignal({ source: () => `${this.category()?.id} ${this.onIdeas()} ${this.threadId()}`, computation: () => 1 });
  /** The list of the category somebody looks at, as a question. */
  private readonly wanted = computed(() => {
    this.turn();
    const category = this.category();
    return category && !this.threadId() ? { keyword: this.keyword(), category: category.id, pages: this.pages() } : null;
  });
  private readonly allThreads = answerTo(() => this.onIdeas() ? null : this.wanted(),
    ({ keyword, category, pages }) => this.asMember(this.forum.threads(keyword, category, pages)));
  private readonly allIdeas = answerTo(() => this.onIdeas() ? this.wanted() : null,
    ({ keyword, category, pages }) => this.asMember(this.forum.ideas(keyword, category, pages)));
  protected readonly list = computed(() => this.onIdeas() ? this.allIdeas : this.allThreads);

  /** Pinned first, then the newest. */
  protected readonly threads = computed(() => visibleItems(this.allThreads.value()?.items ?? []).sort((a, b) =>
    Number(!!b.data.is_pinned) - Number(!!a.data.is_pinned) || (b.created_at ?? '').localeCompare(a.created_at ?? '')));
  /** Most voted first. */
  protected readonly ideas = computed(() => visibleItems(this.allIdeas.value()?.items ?? []).sort((a, b) => (b.data.votes ?? 0) - (a.data.votes ?? 0)));

  private readonly opened = computed(() => {
    this.turn();
    const thread = this.threadId();
    return thread ? { keyword: this.keyword(), thread, pages: this.pages() } : null;
  });
  protected readonly thread = answerTo(this.opened, ({ keyword, thread }) => this.asMember(this.forum.thread(keyword, thread)));
  protected readonly allPosts = answerTo(this.opened, ({ keyword, thread, pages }) => this.asMember(this.forum.posts(keyword, thread, pages)));
  /** The accepted answer first, then in the order they were written. */
  protected readonly posts = computed(() => {
    const accepted = this.thread.value()?.data.accepted_post_ref;
    return visibleItems(this.allPosts.value()?.items ?? []).sort((a, b) =>
      Number(b.id === accepted) - Number(a.id === accepted) || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  });

  protected readonly writing = signal(false);
  protected readonly title = signal('');
  protected readonly body = signal('');
  protected readonly answer = signal('');
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  /** Why what somebody wrote was not taken. */
  protected readonly refused = signal<string | null>(null);
  /** What this person voted on since the page was opened. */
  protected readonly voted = signal<ReadonlySet<string>>(new Set());
  private me: string | null = null;

  protected nameOf({ data }: PortalRecord<ForumCategory>): string {
    return (this.lang.isRtl() && data.name_ar) || data.name || '';
  }

  /** Who wrote it and when, as far as it is known, and how many replied. */
  protected byline({ data, created_at }: PortalRecord<{ author_name?: string | null }>, replies?: number | null): string {
    return [
      data.author_name,
      created_at && this.format.ago(created_at),
      replies ? this.lang.translate('portalCommunity.replies', { count: replies, n: this.format.number(replies) }) : null,
    ].filter(Boolean).join(' · ');
  }

  protected go(queryParams: Record<string, string | null>): void {
    this.notice.set(null);
    this.error.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected more(): void {
    this.pages.update(pages => pages + 1);
  }

  protected begin(): void {
    this.title.set('');
    this.body.set('');
    this.refused.set(null);
    this.writing.set(true);
  }

  /** Posts the new discussion, or the idea. */
  protected post(): void {
    const category = this.category();
    const [title, body, idea] = [this.title().trim(), this.body().trim(), this.onIdeas()];
    if (!category || !title || (!body && !idea)) return;
    const made: Observable<PortalRecord<Moderated>> = idea
      ? this.forum.createIdea(this.keyword(), category.id, title, body)
      : this.forum.createThread(this.keyword(), category.id, title, body);
    this.send(made, this.refused, ({ id }) => {
      this.writing.set(false);
      if (idea) this.again();
      else this.go({ thread: id });
    });
  }

  protected reply(): void {
    const thread = this.threadId();
    const answer = this.answer().trim();
    if (!thread || !answer) return;
    this.send(this.forum.reply(this.keyword(), thread, answer), this.error, () => {
      this.answer.set('');
      this.again();
    });
  }

  protected vote(target: { idea?: string; post?: string }, value: 1 | -1): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.whoAmI().pipe(switchMap(me => this.forum.vote(this.keyword(), target, me, value))).subscribe({
      next: () => {
        this.busy.set(false);
        this.voted.update(voted => new Set(voted).add((target.idea ?? target.post)!));
        this.again();
      },
      error: (e: ApiError) => this.failed(e, this.error),
    });
  }

  /** The portal user's id, read once, as the vote's voter. */
  private whoAmI(): Observable<string> {
    return this.me ? of(this.me) : this.forum.me(this.keyword()).pipe(map(({ id }) => id), tap(id => (this.me = id)));
  }

  private send(call: Observable<PortalRecord<Moderated>>, where: typeof this.error, then: (made: PortalRecord<Moderated>) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    where.set(null);
    call.subscribe({
      next: made => {
        this.busy.set(false);
        then(made);
        this.notice.set(made.data.moderation_status === 'pending' ? 'portalCommunity.waits' : 'portalCommunity.posted');
      },
      error: (e: ApiError) => this.failed(e, where),
    });
  }

  private failed(e: ApiError, where: typeof this.error): void {
    this.busy.set(false);
    if (e.status === 401) this.signedOut.emit();
    else where.set(this.lang.errorText(e));
  }

  /** A read that says so when the session has ended. */
  private asMember<T>(read: Observable<T>): Observable<T> {
    return read.pipe(tap({ error: (e: ApiError) => { if (e.status === 401) this.signedOut.emit(); } }));
  }
}
