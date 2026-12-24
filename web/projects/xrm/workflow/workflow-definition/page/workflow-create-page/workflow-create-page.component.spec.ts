import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowAdminService } from '../../../services/workflow-admin.service';
import { pageProviders } from '../../../../testing/page-providers';
import { WorkflowCreatePageComponent } from './workflow-create-page.component';

function render() {
  const workflows = {
    createDefinition: vi.fn().mockReturnValue(of({ id: 'w-1' })),
    createVersion: vi.fn().mockReturnValue(of({ id: 'v-1' })),
  };
  TestBed.configureTestingModule({
    imports: [WorkflowCreatePageComponent],
    providers: [...pageProviders({}), { provide: WorkflowAdminService, useValue: workflows }],
  });
  const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(WorkflowCreatePageComponent);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const type = (testId: string, text: string) => {
    const input = el.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const create = () => {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
  };
  return { el, workflows, go, type, create };
}

describe('WorkflowCreatePageComponent', () => {
  it('makes the workflow and its first version, then opens the designer', () => {
    const { workflows, go, type, create } = render();
    type('workflow-name', 'Lead approval');
    create();
    expect(workflows.createDefinition).toHaveBeenCalledWith({ logicalname: 'lead-approval', name: 'Lead approval' });
    expect(go).toHaveBeenCalledWith(['/xrm/admin/workflow/definitions', 'w-1', 'versions', 'v-1']);
  });

  it('keeps a name for programs that was typed, and says when it cannot be one', () => {
    const { el, workflows, type, create } = render();
    type('workflow-code', 'Lead Approval');
    type('workflow-name', 'Something else');
    expect(el.querySelector('.field-error')?.textContent).toContain('recordTools.logicalNameShape');
    create();
    expect(workflows.createDefinition).not.toHaveBeenCalled();
    type('workflow-code', 'lead_approval');
    create();
    expect(workflows.createDefinition).toHaveBeenCalledWith({ logicalname: 'lead_approval', name: 'Something else' });
  });

  it('opens the workflow itself when only its first version could not be made', () => {
    const { workflows, go, type, create } = render();
    workflows.createVersion.mockReturnValue(throwError(() => ({ kind: 'internal' })));
    type('workflow-name', 'Lead approval');
    create();
    expect(go).toHaveBeenCalledWith(expect.anything(), { queryParams: { id: 'w-1' } });
  });

  it('says why it could not be made', () => {
    const { el, workflows, type, create } = render();
    workflows.createDefinition.mockReturnValue(throwError(() => ({ kind: 'conflict' })));
    type('workflow-name', 'Lead approval');
    create();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
