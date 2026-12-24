import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiError, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

export type FeedKind = 'post' | 'record_event';

/** One feed item (`GET /api/v1/feed`). */
export interface FeedItem {
  kind: FeedKind;
  id: string;
  occurred_at: string;
  actor: string | null;
  body: string | null;
  entity: string | null;
  record_id: string | null;
  operation: string | null;
  record_name: string | null;
}

export interface FeedPage {
  items: FeedItem[];
  next_cursor?: string | null;
}

/** Longest post the server keeps (`feed_post.body`). */
const MAX_POST = 4000;
const PAGE_SIZE = '25';

/** The catalog key that describes a record event. Pure. */
export function feedEventKey(operation: string | null): string {
  switch (operation) {
    case 'create': return 'feed.event.create';
    case 'delete': return 'feed.event.delete';
    case 'restore': return 'feed.event.restore';
    default: return 'feed.event.update';
  }
}

/**
 * C3-T2: the signed-in person's feed — colleagues' posts and changes to the
 * records they follow (C3-T1), newest first, with a filter by kind and a
 * composer. The server decides what the person may see; a record they can
 * no longer read never appears. Older items load on demand (keyset).
 */
@Component({
  selector: 'xrm-feed',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MomentPipe, PageHeaderComponent, RecordNameComponent, TranslatePipe],
  templateUrl: './feed.component.html',
  styles: `
    .feed { max-inline-size: 48rem; }
    .feed-body { white-space: pre-line; overflow-wrap: anywhere; }
    .feed-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .125rem 1rem; }
  `,
})
export class FeedComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly maxPost = MAX_POST;
  readonly filters: { value: FeedKind | null; label: string }[] = [
    { value: null, label: 'feed.filter.all' },
    { value: 'post', label: 'feed.filter.posts' },
    { value: 'record_event', label: 'feed.filter.records' },
  ];

  readonly items = signal<FeedItem[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly kind = signal<FeedKind | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly draft = signal('');
  readonly posting = signal(false);
  readonly postError = signal<string | null>(null);

  readonly eventKey = feedEventKey;

  ngOnInit(): void {
    this.load(null);
  }

  setKind(kind: FeedKind | null): void {
    if (kind === this.kind()) return;
    this.kind.set(kind);
    this.items.set([]);
    this.load(null);
  }

  reload(): void {
    this.load(null);
  }

  more(): void {
    const cursor = this.nextCursor();
    if (cursor) this.load(cursor);
  }

  post(event: Event): void {
    event.preventDefault();
    const body = this.draft().trim().slice(0, MAX_POST);
    if (!body || this.posting()) return;
    this.posting.set(true);
    this.postError.set(null);
    this.sdk.post<unknown>('/api/v1/feed_post', { body: { body } }).subscribe({
      next: () => {
        this.posting.set(false);
        this.draft.set('');
        this.items.set([]);
        this.load(null);
      },
      error: (e: ApiError) => {
        this.posting.set(false);
        this.postError.set(this.lang.errorText(e));
      },
    });
  }

  private load(cursor: string | null): void {
    const params: Record<string, string> = { page_size: PAGE_SIZE };
    if (cursor) params['cursor'] = cursor;
    const kind = this.kind();
    if (kind) params['kind'] = kind;
    this.loading.set(true);
    this.error.set(null);
    this.sdk.get<FeedPage>('/api/v1/feed', { query: params }).subscribe({
      next: page => {
        this.items.update(items => (cursor ? [...items, ...page.items] : page.items));
        this.nextCursor.set(page.next_cursor ?? null);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
