import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { FileUploadService } from '@attome/xrm/core/entity/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../../testing/page-providers';
import { refusedFor, uploadStub } from '../../../../../testing/uploads';
import { ImageUploadComponent } from './image-upload.component';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, ImageUploadComponent],
  template: `<form [formGroup]="form"><xrm-image-upload fieldName="photo" entityName="user_account" [recordId]="record()" /></form>`,
})
class HostComponent {
  readonly record = signal<string | null>('r1');
  readonly form = new FormGroup({ photo: new FormControl<string | null>(null) });
}

const picture = () => new File(['x'], 'me.png', { type: 'image/png' });

describe('ImageUploadComponent', () => {
  let files: ReturnType<typeof uploadStub>;

  beforeEach(() => {
    files = uploadStub();
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [...pageProviders({}), { provide: FileUploadService, useFactory: () => files }],
    });
  });

  function render(set: (host: HostComponent) => void = () => undefined) {
    const fixture = TestBed.createComponent(HostComponent);
    set(fixture.componentInstance);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    return {
      fixture, el, control: fixture.componentInstance.form.controls.photo,
      field: fixture.debugElement.query(By.directive(ImageUploadComponent)).componentInstance as ImageUploadComponent,
    };
  }

  it('asks to save a new record first', () => {
    const { el } = render(host => host.record.set(null));
    expect(el.textContent).toContain('formPages.saveTheRecordFirst');
    expect(el.querySelector('input[type="file"]')).toBeNull();
  });

  it('shows a chosen picture at once and holds its key until the form is saved', async () => {
    const { fixture, el, field, control } = render();
    expect(el.textContent).toContain('recordTools.addPicture');
    await field.take([picture()]);
    fixture.detectChanges();
    expect(control.value).toBe('user_account/r1/photo/me.png');
    expect(control.dirty).toBe(true);
    expect(el.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    expect(el.textContent).toContain('formPages.saveToKeep');
    // regression: it kept asking to save after the save
    control.markAsPristine();
    fixture.detectChanges();
    expect(el.textContent).not.toContain('formPages.saveToKeep');
    // The picture is shown already; it is not fetched once more.
    expect(files.getDownloadUrl).not.toHaveBeenCalled();
  });

  it('shows the picture the record has', () => {
    const { el, field } = render(host => host.form.setValue({ photo: 'user_account/r1/photo/old.png' }));
    expect(files.getDownloadUrl).toHaveBeenCalledWith('user_account', 'r1', 'photo');
    expect(field.preview()).toBe('http://storage/file');
    expect(el.textContent).toContain('recordTools.changePicture');
    expect(field.unsaved()).toBe(false);
  });

  it('takes only pictures', async () => {
    const { fixture, el, field, control } = render();
    await field.take([new File(['x'], 'cv.pdf', { type: 'application/pdf' })]);
    fixture.detectChanges();
    expect(files.createSession).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('recordTools.notImage');
    expect(control.value).toBeNull();
  });

  it('says why a picture was refused and shows the one before again', async () => {
    files = uploadStub({ getStatus: refusedFor('type_mismatch') });
    const { field, control } = render(host => host.form.setValue({ photo: 'user_account/r1/photo/old.png' }));
    await field.take([picture()]);
    expect(field.problem()).toContain('recordTools.fileMismatch');
    expect(field.preview()).toBe('http://storage/file');
    expect(control.value).toBe('user_account/r1/photo/old.png');
  });

  it('takes the picture off', () => {
    const { el, field, control } = render(host => host.form.setValue({ photo: 'user_account/r1/photo/old.png' }));
    el.querySelector<HTMLButtonElement>('[data-testid="photo-remove"]')!.click();
    expect(control.value).toBeNull();
    expect(control.dirty).toBe(true);
    expect(field.preview()).toBeNull();
  });
});
