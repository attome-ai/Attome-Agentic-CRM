import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { DialogService } from '@attome/base/dialog';
import { FileUploadService } from '@attome/xrm/core/entity/shared';
import { throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../../testing/page-providers';
import { refusedFor, uploadStub } from '../../../../../testing/uploads';
import { AttachmentComponent } from './attachment.component';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, AttachmentComponent],
  template: `<form [formGroup]="form"><xrm-attachment fieldName="scan" [entityName]="entity()" [recordId]="record()" [many]="many()" [maxFiles]="most()" /></form>`,
})
class HostComponent {
  readonly entity = signal<string | null>('contact');
  readonly record = signal<string | null>('r1');
  readonly many = signal(false);
  readonly most = signal(20);
  readonly form = new FormGroup({ scan: new FormControl<string | string[] | null>(null) });
}

const pdf = (name = 'passport.pdf') => new File(['x'], name, { type: 'application/pdf' });
const KEY = 'contact/r1/scan/00000000-0000-0000-0000-000000000000-old.pdf';

describe('AttachmentComponent', () => {
  let files: ReturnType<typeof uploadStub>;

  beforeEach(() => {
    files = uploadStub();
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [...pageProviders({}), { provide: FileUploadService, useFactory: () => files }, { provide: DialogService, useValue: {} }],
    });
  });

  function render(set: (host: HostComponent) => void = () => undefined) {
    const fixture = TestBed.createComponent(HostComponent);
    set(fixture.componentInstance);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const all = (id: string) => el.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`);
    return {
      fixture, el, all, control: fixture.componentInstance.form.controls.scan,
      field: fixture.debugElement.query(By.directive(AttachmentComponent)).componentInstance as AttachmentComponent,
    };
  }

  it('asks to save a new record first: an upload belongs to one', () => {
    const { el } = render(host => host.record.set(null));
    expect(el.textContent).toContain('recordTools.saveBeforeFile');
    expect(el.querySelector('input[type="file"]')).toBeNull();
  });

  it('sends a file and holds its key until the form is saved', async () => {
    const { fixture, el, all, field, control } = render();
    await field.take([pdf()]);
    fixture.detectChanges();
    expect(files.createSession).toHaveBeenCalledWith('contact', 'r1', 'scan', expect.objectContaining({ filename: 'passport.pdf', content_type: 'application/pdf' }));
    expect(control.value).toBe('contact/r1/scan/passport.pdf');
    expect(control.dirty).toBe(true);
    // The server gives out only what the record holds.
    expect(all('file-download')).toHaveLength(0);
    expect(el.textContent).toContain('formPages.saveToKeep');
    // regression: it kept saying "Save to keep this file" after the save
    control.markAsPristine();
    fixture.detectChanges();
    expect(all('file-download')).toHaveLength(1);
    expect(el.textContent).not.toContain('formPages.saveToKeep');
  });

  it('says why a file was not taken, and keeps the one there', async () => {
    files = uploadStub({ getStatus: refusedFor('blocked') });
    const { fixture, el, field, control } = render(host => host.form.setValue({ scan: KEY }));
    await field.take([pdf()]);
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('recordTools.fileBlocked');
    expect(control.value).toBe(KEY);
    expect(control.dirty).toBe(false);
  });

  it('takes a dropped file', () => {
    const { el, field } = render();
    const take = vi.spyOn(field, 'take').mockResolvedValue();
    const drop = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files: [pdf()] } });
    el.querySelector('.file-drop')!.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    expect(take).toHaveBeenCalledWith([expect.any(File)]);
  });

  it('downloads the file; a failure is said', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { fixture, el, all } = render(host => host.form.setValue({ scan: KEY }));
    all('file-download')[0].click();
    expect(files.getDownloadUrl).toHaveBeenCalledWith('contact', 'r1', 'scan', undefined);
    expect(open).toHaveBeenCalledWith('http://storage/file', '_blank', 'noopener');
    // regression: a download that failed said nothing
    files.getDownloadUrl.mockReturnValue(throwError(() => ({ kind: 'not_found' })) as never);
    all('file-download')[0].click();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    open.mockRestore();
  });

  it('takes the file off', () => {
    const { all, control } = render(host => host.form.setValue({ scan: KEY }));
    all('file-remove')[0].click();
    expect(control.value).toBeNull();
    expect(control.dirty).toBe(true);
  });

  it('has nothing left to save after an earlier version was put back', () => {
    const { field, control } = render(host => host.form.setValue({ scan: KEY }));
    field.versionRestored({ version_no: 1, object_key: 'contact/r1/scan/first.pdf' });
    expect(control.value).toBe('contact/r1/scan/first.pdf');
    expect(control.pristine).toBe(true);
    expect(field.kept()).toEqual(['contact/r1/scan/first.pdf']);
  });

  it('holds many files, as many as there is room for', async () => {
    const { fixture, el, all, field, control } = render(host => { host.many.set(true); host.most.set(3); host.form.setValue({ scan: [KEY] }); });
    await field.take([pdf('a.pdf'), new File(['x'], 'b.exe'), pdf('c.pdf')]);
    fixture.detectChanges();
    expect(control.value).toEqual([KEY, 'contact/r1/scan/a.pdf']);
    expect(field.problems()).toEqual([expect.stringContaining('recordTools.tooManyFiles'), expect.stringContaining('b.exe: recordTools.fileType')]);
    expect(all('file')).toHaveLength(2);
    all('file-remove')[0].click();
    expect(control.value).toEqual(['contact/r1/scan/a.pdf']);
    expect(el.querySelector('xrm-file-versions')).toBeNull();
  });
});
