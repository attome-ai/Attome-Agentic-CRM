import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogService } from '@attome/base/dialog';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FileUploadService } from '../../shared/field/file-upload.service';
import { DocumentFolderBrowserComponent, DOCUMENT_ROW_HEIGHT_PX, folderLabel } from './document-folder-browser.component';
import { pageProviders } from '../../../../testing/page-providers';

/**
 * FE-6 — the tree route has no LIMIT, so a folder with thousands of documents
 * arrives as one array. The list must window it: the DOM holds only the rows
 * that fit the viewport (plus the strategy's buffer), never one `<li>` per file.
 */
describe('DocumentFolderBrowserComponent virtual scrolling (FE-6)', () => {
  const FILE_COUNT = 5000;
  let fixture: ComponentFixture<DocumentFolderBrowserComponent>;
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };

  const files = Array.from({ length: FILE_COUNT }, (_, i) => ({
    id: `doc-${String(i).padStart(5, '0')}`,
    name: `report-${String(i).padStart(5, '0')}.pdf`,
    file: `uploads/doc-${i}.pdf`,
    source_field: null,
    created_at: '2026-08-01T00:00:00Z',
    modified_at: '2026-08-01T00:00:00Z',
    size_bytes: 1024 * (i + 1),
    row_version: 1,
  }));

  beforeEach(async () => {
    api = {
      get: vi.fn().mockReturnValue(of({ entities: [], records: [], folders: [], files })),
      post: vi.fn().mockReturnValue(of({})),
      patch: vi.fn().mockReturnValue(of({})),
    };

    await TestBed.configureTestingModule({
      imports: [DocumentFolderBrowserComponent],
      providers: [
        ...pageProviders(api),
        { provide: MenuService, useValue: { creatable: () => [] } },
        { provide: EntityService, useValue: { get: vi.fn().mockReturnValue(of({ data: {} })), delete: vi.fn() } },
        { provide: FileUploadService, useValue: {} },
        { provide: DialogService, useValue: { confirm: vi.fn(), prompt: vi.fn(), error: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DocumentFolderBrowserComponent);
    fixture.componentRef.setInput('entityName', 'user_account');
    fixture.componentRef.setInput('recordId', 'user-1');
    fixture.componentRef.setInput('folder', 'Documents');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('flattens every file into the virtual list without dropping any', () => {
    const items = fixture.componentInstance.listItems();
    expect(items).toHaveLength(FILE_COUNT);
    expect(items.every(item => item.kind === 'file')).toBe(true);
  });

  it('renders only a window of rows, not one per file', () => {
    const viewport: HTMLElement | null = fixture.nativeElement.querySelector('cdk-virtual-scroll-viewport');
    expect(viewport).not.toBeNull();
    const rendered = fixture.nativeElement.querySelectorAll('li.docs-row').length;
    // jsdom reports a 0px viewport, so the strategy renders at most its
    // buffer's worth of rows — the point is that it is bounded by the
    // viewport, not by the data. A per-file render would be 5000.
    expect(rendered).toBeLessThan(FILE_COUNT / 10);
  });

  it('pins the viewport item size to the row height the stylesheet uses', () => {
    expect(fixture.componentInstance.rowHeight).toBe(DOCUMENT_ROW_HEIGHT_PX);
    expect(DOCUMENT_ROW_HEIGHT_PX).toBe(48);
  });

  it('writes the folders the product makes in words, and a person\'s own as they are', () => {
    expect(folderLabel('uploads')).toBe('Uploads');
    expect(folderLabel('signed_contract')).toBe('Signed contract');
    expect(folderLabel('Offers 2027')).toBe('Offers 2027');
  });

  it('offers what can be done with the documents that are selected', () => {
    const page = fixture.componentInstance;
    expect(page.canChangeSelection()).toBe(false);
    page.selectedIds.set(new Set(['doc-00001']));
    expect(page.canRenameSelection()).toBe(true);
    page.selectedIds.set(new Set(['doc-00001', 'doc-00002']));
    expect(page.canRenameSelection()).toBe(false);
    expect(page.canChangeSelection()).toBe(true);
  });

  // regression: a document taken along was looked for in the folder it was carried to, so nothing moved.
  it('moves a document into another folder than the one it was in', () => {
    const update = vi.fn().mockReturnValue(of({}));
    (TestBed.inject(EntityService) as unknown as { update: unknown }).update = update;
    const page = fixture.componentInstance;
    page.selectedIds.set(new Set(['doc-00001']));
    page.cutSelection();
    api.get.mockReturnValue(of({ entities: [], records: [], folders: [], files: [] }));
    page.goTo({ entity: 'user_account', recordId: 'user-1', recordName: 'Sara', folder: 'Archive' });
    page.pasteIntoMenuFolder();
    expect(update).toHaveBeenCalledWith('attome_document', 'doc-00001', { folder: 'Archive' }, 1);
  });
});
