import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent, stateText } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { Subject, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';

import {
  CreateWorkRequestFromOfferingResponse, KnowledgeSuggestion, OfferingSummary, ServiceAdminService,
} from '../../services/service-admin.service';

/** What a request can be about (`service_work_request.request_type`). */
export const REQUEST_KINDS = [
  'it_request', 'access_request', 'hr_request', 'issue_report', 'change_request', 'project_request', 'custom',
] as const;

/** The kind a request for this service usually is. Pure. */
export function kindFor(category: string | null | undefined): string {
  const kind = `${category ?? ''}_request`;
  return (REQUEST_KINDS as readonly string[]).includes(kind) ? kind : 'custom';
}

/** From this many services on, there is a box to find one with. */
const FIND_FROM = 9;

/**
 * "New request": somebody picks one of the services on offer and says what
 * they need. Priority, time target and queue come from the service
 * (`attome_service::offering::create_work_request_from_offering`). While the
 * title is typed, articles that may already answer it show (G2-T4).
 */
@Component({
  selector: 'attome-service-new-request-picker',
  standalone: true,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, ShippedNamePipe, StatusComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './new-request-picker.component.html',
  styles: `
    .request-articles { display: grid; gap: .75rem; margin: .5rem 0 0; padding: 0; list-style: none; }
    .request-articles > li { display: grid; gap: .125rem; padding-inline-start: .75rem; border-inline-start: 3px solid var(--color-accent-soft); }
    .request-articles .row-note { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  `,
})
export class NewRequestPickerComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ServiceAdminService);
  private readonly auth = inject(AuthService);

  /** `null` while they are being fetched. */
  readonly offerings = signal<OfferingSummary[] | null>(null);
  readonly error = signal('');
  readonly find = signal('');
  readonly chosen = signal<string | null>(null);
  readonly title = signal('');
  readonly description = signal('');
  readonly kind = signal('custom');
  readonly suggestions = signal<KnowledgeSuggestion[]>([]);
  readonly sending = signal(false);
  readonly refused = signal('');
  readonly sent = signal<CreateWorkRequestFromOfferingResponse | null>(null);
  readonly copied = signal(false);

  protected readonly kinds = REQUEST_KINDS;
  protected readonly request = entityFormRoute('service_work_request');
  protected readonly searchable = computed(() => (this.offerings()?.length ?? 0) >= FIND_FROM);
  /** The services that match what was typed; the chosen one stays. */
  protected readonly shown = computed(() => {
    const text = this.find().trim().toLowerCase();
    return (this.offerings() ?? []).filter(o =>
      !text || o.id === this.chosen() || `${o.name} ${o.description ?? ''}`.toLowerCase().includes(text));
  });
  private readonly typed = new Subject<string>();

  constructor() {
    this.typed.pipe(
      debounceTime(400),
      distinctUntilChanged(),
      switchMap(text => text.length < 3
        ? of<KnowledgeSuggestion[]>([])
        : this.svc.suggestKnowledge(text).pipe(catchError(() => of<KnowledgeSuggestion[]>([])))),
      takeUntilDestroyed(),
    ).subscribe(found => this.suggestions.set(found));
    this.load();
  }

  load(): void {
    this.error.set('');
    this.offerings.set(null);
    this.svc.listActiveOfferings().subscribe({
      next: offerings => this.offerings.set(offerings),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  choose(offering: OfferingSummary): void {
    this.chosen.set(offering.id);
    this.kind.set(kindFor(offering.category));
  }

  /** The title changed: looks for articles that may answer it. */
  onTitle(value: string): void {
    this.title.set(value);
    this.typed.next(value.trim());
  }

  priority(offering: OfferingSummary): string {
    return this.lang.translate('newRequest.priority', { priority: stateText(this.lang, offering.default_priority) });
  }

  send(): void {
    const offering = this.chosen();
    const requester = this.auth.userId();
    const title = this.title().trim();
    if (!offering || !requester || !title || this.sending()) return;
    this.sending.set(true);
    this.refused.set('');
    this.svc.createWorkRequestFromOffering(offering, {
      title,
      description: this.description().trim() || null,
      request_type: this.kind(),
      requester_id: requester,
    }).subscribe({
      next: response => {
        this.sending.set(false);
        this.sent.set(response);
      },
      error: (e: ApiError) => {
        this.sending.set(false);
        this.refused.set(this.lang.errorText(e));
      },
    });
  }

  copy(code: string): void {
    navigator.clipboard?.writeText(code).then(() => this.copied.set(true), () => this.copied.set(false));
  }

  startAnother(): void {
    this.sent.set(null);
    this.copied.set(false);
    this.chosen.set(null);
    this.onTitle('');
    this.description.set('');
    this.suggestions.set([]);
  }
}
