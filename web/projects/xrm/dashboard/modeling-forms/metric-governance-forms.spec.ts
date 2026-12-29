import { TestBed } from '@angular/core/testing';
import { Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NEVER, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { ATTOME_CONFIG } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity';
import type { EntitySchema } from '@attome/xrm';
import { pageProviders } from '../../testing/page-providers';
import { MetricCommentFormComponent } from './metric-comment-form/metric-comment-form.component';
import { MetricScorecardFormComponent } from './metric-scorecard-form/metric-scorecard-form.component';
import { MetricScorecardItemFormComponent } from './metric-scorecard-item-form/metric-scorecard-item-form.component';

function schema(entity: string, field: string): EntitySchema {
  return {
    id: 'e1', name: entity, logical_name: entity,
    fields: [
      { id: 'f1', entity_id: 'e1', name: field, display_name: field, field_type: 'text', options: null, sort_order: 0, is_required: false },
    ],
  } as unknown as EntitySchema;
}

const CASES: [string, Type<unknown>, string, string][] = [
  ['metric_scorecard', MetricScorecardFormComponent, 'name', 'Board'],
  ['metric_scorecard_item', MetricScorecardItemFormComponent, 'sort_order', '1'],
  ['metric_comment', MetricCommentFormComponent, 'body', 'Ahead of plan.'],
];

/** P9-T14: the metric governance forms (P9-T1) on the shared base form. */
describe('metric governance forms (P9-T14)', () => {
  for (const [entity, form, field, value] of CASES) {
    it(`${entity}: shows its details`, () => {
      TestBed.configureTestingModule({
        imports: [form],
        providers: [
          ...pageProviders({}),
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
          {
            provide: EntityService,
            useValue: {
              getSchema: () => of(schema(entity, field)),
              list: () => NEVER,
              get: () => of({ id: 'r1', row_version: 1, data: { [field]: value } }),
            },
          },
        ],
      });
      const fixture = TestBed.createComponent(form);
      fixture.componentRef.setInput('name', entity);
      fixture.componentRef.setInput('id', 'r1');
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.xf-section-title')?.textContent?.trim()).toBe('xrmForm.tabs.details');
    });
  }
});
