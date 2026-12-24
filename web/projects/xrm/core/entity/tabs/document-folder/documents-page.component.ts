import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { PageHeaderComponent } from '@attome/base/ui';
import { DocumentFolderBrowserComponent } from './document-folder-browser.component';

/**
 * Every document this person may open, by the record it belongs to: the
 * record's own Documents tab, started one level above the records.
 */
@Component({
  selector: 'xrm-documents-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentFolderBrowserComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'documents.title' | translate" [lead]="'documents.lead' | translate" />
      <attome-document-folder-browser [entityName]="null" [recordId]="null" [folder]="null" />
    </div>
  `,
})
export class DocumentsPageComponent {}
