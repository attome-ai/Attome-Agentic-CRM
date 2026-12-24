import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { FileUploadService } from '../../../shared/field/file-upload.service';
import { FieldValueComponent } from './field-value.component';

const KEY = 'contact/r1/resume/00000000-0000-0000-0000-000000000000-cv.pdf';

describe('a value to read', () => {
  const getDownloadUrl = vi.fn(() => of({ download_url: 'https://files/cv', expires_in_secs: 60 }));

  beforeEach(() => TestBed.configureTestingModule({
    providers: [...pageProviders({ get: vi.fn(() => of({ items: [] })), post: vi.fn() }), { provide: FileUploadService, useValue: { getDownloadUrl } }],
  }));

  function draw(field_type: FieldSchema['field_type'], value: unknown, options: unknown = null, name = 'value', row: Record<string, unknown> | null = null) {
    const fixture = TestBed.createComponent(FieldValueComponent);
    fixture.componentRef.setInput('field', { id: 'f', entity_id: 'e', name, display_name: 'Value', field_type, options, sort_order: 0, is_required: false });
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('row', row);
    fixture.componentRef.setInput('entityName', 'contact');
    fixture.componentRef.setInput('recordId', 'r1');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, face: el.getAttribute('data-face'), text: el.textContent?.replace(/\s+/g, ' ').trim() };
  }

  it('shows a linked record by its name', () => {
    expect(draw('lookup', 'a1', { target_entity_name: 'account' })).toMatchObject({ face: 'record', text: 'name of a1' });
    expect(draw('text', 'a1', { polymorphic: { pair: 'about_entity' } }, 'about_id', { about_entity: 'lead' })).toMatchObject({ face: 'record', text: 'name of a1' });
  });

  it('opens an address and writes nothing as a dash', () => {
    expect(draw('text', 'info@example.com', null, 'email').el.querySelector('a')?.getAttribute('href')).toBe('mailto:info@example.com');
    expect(draw('text', 'example.com', null, 'website').el.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(draw('text', '  ', null, 'title').face).toBe('nothing');
  });

  // negative: a link that would run a script is made harmless.
  it('does not run what stands in an address', () => {
    expect(draw('text', 'javascript:alert(1)', null, 'website').el.querySelector('a')?.getAttribute('href')).toMatch(/^unsafe:/);
  });

  it('shows a state with its colour and a choice as a chip', () => {
    expect(draw('choice', 'draft', { choices: ['draft'] }, 'status').face).toBe('state');
    expect(draw('choice', ['a', 'b'], { choices: ['a', 'b'], multi: true }).face).toBe('choice');
  });

  it('names a file and opens it', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { el, text } = draw('file', KEY);
    expect(text).toBe('cv.pdf');
    el.querySelector('button')?.click();
    expect(getDownloadUrl).toHaveBeenCalledWith('contact', 'r1', 'value', KEY);
    expect(open).toHaveBeenCalledWith('https://files/cv', '_blank', 'noopener');
  });
});
