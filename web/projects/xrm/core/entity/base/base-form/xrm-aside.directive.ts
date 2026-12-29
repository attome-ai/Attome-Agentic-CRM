import { Directive, TemplateRef, inject } from '@angular/core';

/**
 * What a form shows beside its first tab while the record is read:
 * `<ng-template xrmAside>…</ng-template>` inside `<xrm-base-form>`, cards one
 * under the other. "Latest" follows by itself. While the record is changed the
 * fields have the whole width, and nothing stands beside them.
 */
@Directive({ selector: 'ng-template[xrmAside]', standalone: true })
export class XrmAsideDirective {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}
