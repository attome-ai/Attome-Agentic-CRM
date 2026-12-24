import { TestBed } from '@angular/core/testing';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { AssignButtonComponent } from './assign-button.component';

describe('AssignButtonComponent', () => {
  function render(admin: boolean, recordIds = ['r1']) {
    TestBed.configureTestingModule({
      imports: [AssignButtonComponent],
      providers: [...pageProviders({}), { provide: EntityService, useValue: {} }, { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => admin } }],
    });
    const fixture = TestBed.createComponent(AssignButtonComponent);
    fixture.componentRef.setInput('entity', 'service_ticket');
    fixture.componentRef.setInput('recordIds', recordIds);
    fixture.detectChanges();
    const button = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="record-assign"]');
    return { fixture, button };
  }

  // negative: nobody but an administrator is offered it.
  it('is there for administrators only', () => {
    expect(render(false).button()).toBeNull();
    TestBed.resetTestingModule();
    expect(render(true).button()).not.toBeNull();
  });

  it('needs a selection', () => {
    expect(render(true, []).button()!.disabled).toBe(true);
  });

  it('tells the list only when a record changed hands', () => {
    const { fixture } = render(true);
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    fixture.componentInstance.isOpen.set(true);
    fixture.componentInstance.done(false);
    expect(changed).not.toHaveBeenCalled();
    fixture.componentInstance.done(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.isOpen()).toBe(false);
  });
});
