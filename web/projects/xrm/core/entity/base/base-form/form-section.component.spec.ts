import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { afterEach, describe, expect, it } from 'vitest';
import { testField } from '../../../../testing/list';
import { recordProviders } from '../../../../testing/record';
import { EngineFormBase, type XrmFormTabDef } from '../xrm-form.base';
import { FormSectionComponent } from './form-section.component';
import { XrmBaseFormComponent } from './xrm-base-form.component';
import { XrmTabDirective } from './xrm-tab.directive';

const FIELDS = ['name', 'terms', 'reference'].map(name => testField(name, 'text', { display_name: name === 'terms' ? 'Payment terms' : name }));

@Component({
  selector: 'xrm-test-sections-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective],
  template: `
    <xrm-base-form [form]="this" [formGroup]="form()" idPrefix="sections">
      <ng-template xrmTab="main">
        <xrm-form-section data-testid="open" [form]="this" heading="sectionsForm.who" [columns]="4" [hints]="{ name: 'As on the contract' }" [names]="['name']">
          <p data-testid="between">between</p>
        </xrm-form-section>
        <xrm-form-section data-testid="folded" folded [form]="this" heading="sectionsForm.more" [names]="['terms', 'reference']" />
        <xrm-form-section data-testid="none" [form]="this" heading="sectionsForm.none" [names]="['not_of_this_type']" />
      </ng-template>
    </xrm-base-form>
  `,
})
class TestSectionsFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [{ id: 'main', label: 'Main', icon: 'las la-list-alt' }];
  }
}

function open() {
  const record = recordProviders({ entity: 'agreement', name: 'Agreement', fields: FIELDS, data: { name: 'Alpha' } });
  TestBed.configureTestingModule({ imports: [TestSectionsFormComponent], providers: record.providers });
  const fixture = TestBed.createComponent(TestSectionsFormComponent);
  fixture.componentRef.setInput('name', 'agreement');
  fixture.componentRef.setInput('id', 'r1');
  const el = fixture.nativeElement as HTMLElement;
  document.body.append(el);
  fixture.detectChanges();
  // What helps to fill a field in is there while somebody does.
  fixture.componentInstance.edit();
  fixture.detectChanges();
  return (name: string) => el.querySelector<HTMLElement>(`[data-testid="${name}"]`)!;
}

describe('a part of a form', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('stands open, in as many columns as asked, with what helps under a field and what stands between the tags', () => {
    const section = open()('open');
    expect(section.querySelector('h2')?.textContent).toBe('sectionsForm.who');
    expect(section.querySelector('.xf-grid-4 attome-field-input')?.textContent).toContain('As on the contract');
    expect(section.querySelector('.xf-section-body [data-testid="between"]')).not.toBeNull();
  });

  it('says what is in it while it is folded', () => {
    const section = open()('folded');
    const fold = section.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')?.textContent?.trim()).toBe('sectionsForm.more Payment terms and reference');
    expect(fold.querySelectorAll('.xf-grid-2 attome-field-input')).toHaveLength(2);
  });

  it('is not drawn when the record type has none of its fields', () => {
    expect(open()('none').children).toHaveLength(0);
  });
});
