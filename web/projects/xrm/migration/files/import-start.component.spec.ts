import { TestBed } from '@angular/core/testing';
import { FileDropComponent } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { ImportStartComponent } from './import-start.component';

const FIELDS = [
  { name: 'name', display_name: 'Name, full', field_type: 'text' }, { name: 'logo', display_name: 'Logo', field_type: 'image' },
  { name: 'score', display_name: 'Score', field_type: 'number', is_read_only: true }, { name: 'city', display_name: 'City', field_type: 'text' },
];

describe('ImportStartComponent (A23-T8)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(type: string | null = null, existing = false) {
    const api = {
      get: vi.fn((path: string) => of(path.startsWith('/api/v1/schema/') ? { name: 'Contact', plural_name: 'Contacts', fields: FIELDS } : { items: [], fields: [], attributes: [] })),
      getAllPages: vi.fn(() => of([])),
      post: vi.fn((_path: string, _body: FormData) => of({ job_id: 'i-1', existing }) as never),
    };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    const page = await openInTest(ImportStartComponent, { type });
    const drop = async (name: string): Promise<File> => {
      const file = new File(['Name\r\nAcme'], name);
      page.part(FileDropComponent).files.emit([file]);
      await page.settle();
      return file;
    };
    return { ...page, api, drop };
  }

  it('reads a CSV file into the chosen record type and opens its import', async () => {
    const { api, part, find, drop, type, submit, navigate, settle } = await open();
    expect(find<HTMLButtonElement>('[data-read]').disabled).toBe(true);
    part(TypePickerComponent).value.set('contact');
    const file = await drop('people.csv');
    await settle();
    expect(find('[data-file]').textContent).toContain('people.csv');
    await type('[data-encoding]', 'windows-1256', 'change');
    await submit('form');
    const [path, body] = api.post.mock.calls[0];
    expect(path).toBe('/api/v1/contact/imports');
    expect((body.get('file') as File).name).toBe(file.name);
    expect(JSON.parse(body.get('options') as string)).toEqual({ encoding: 'windows-1256', stage_only: true });
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { type: 'contact', id: 'i-1', again: null } }));
  });

  it('asks for the sheet of a workbook instead of an encoding, and says when the file was brought in before', async () => {
    const { api, has, drop, type, submit, navigate } = await open('contact', true);
    await drop('people.xlsx');
    expect(has('[data-encoding]')).toBe(false);
    await type('[data-sheet]', ' Customers ');
    await submit('form');
    expect(JSON.parse(api.post.mock.calls[0][1].get('options') as string)).toEqual({ sheet: 'Customers', stage_only: true });
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { type: 'contact', id: 'i-1', again: 1 } }));
  });

  it('refuses a file nobody can read, and says what went wrong with one the server refused', async () => {
    const { api, drop, has, text, submit } = await open('contact');
    await drop('people.pdf');
    expect(text('[role="alert"]')).toBe('imports.notAFile');
    expect(has('[data-file]')).toBe(false);
    await drop('people.csv');
    expect(has('[role="alert"]')).toBe(false);
    api.post.mockReturnValue(throwError(() => ({ kind: 'forbidden', status: 403, message: '' })) as never);
    await submit('form');
    expect(text('[role="alert"]')).toBe('imports.mayNot');
  });

  it('makes a file with the headings of every field that can be filled', async () => {
    const saved: Blob[] = [];
    Object.assign(URL, { createObjectURL: (file: Blob) => { saved.push(file); return 'blob:x'; }, revokeObjectURL: () => undefined });
    const { press } = await open('contact');
    await press('[data-template]');
    expect(saved[0].type).toContain('text/csv');
    // The mark at the start tells Excel that the letters are Unicode.
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await saved[0].arrayBuffer());
    expect(text).toBe('\uFEFF"Name, full",City\r\n');
  });
});
