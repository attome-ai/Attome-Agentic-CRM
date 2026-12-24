import { Injectable, computed, inject, signal } from '@angular/core';
import { LangService } from '@attome/base';
import { AdminService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';

import type { AccessReviewCampaign } from './access-reviews.service';

/** What a review goes through, in words. */
@Injectable({ providedIn: 'root' })
export class ReviewWords {
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);
  private readonly admin = inject(AdminService);

  private readonly wantsTypes = signal(false);
  private readonly entities = answerTo(() => (this.wantsTypes() ? 1 : null), () => this.admin.listEntities());
  private readonly typeOf = computed(() => new Map(this.entities.value()?.map(one => [one.id, one.logicalname])));

  say(key: string, params?: Record<string, unknown>): string { return this.lang.translate(`accessReviews.${key}`, params); }

  /** "Everybody with the role Sales", "Shared records: Account". */
  covers({ scope, scope_role_id, scope_team_id, scope_entity_id }: AccessReviewCampaign): string {
    if (scope === 'role') return this.say('covers.role', { name: this.types.shipped(this.names.record('role', scope_role_id) || '…') });
    if (scope === 'team') return this.say('covers.team', { name: this.names.record('team', scope_team_id) || '…' });
    if (scope !== 'entity_share') return this.say(`covers.${scope}`);
    if (!this.wantsTypes()) queueMicrotask(() => this.wantsTypes.set(true));
    const type = this.typeOf().get(scope_entity_id ?? '');
    return this.say('covers.entity_share', { name: type ? this.types.label(type) : '…' });
  }

  isOpen(review: AccessReviewCampaign): boolean { return review.status === 'active'; }
}
