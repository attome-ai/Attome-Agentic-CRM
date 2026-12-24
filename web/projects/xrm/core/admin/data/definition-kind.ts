import { inject, Pipe, type PipeTransform } from '@angular/core';
import { LangService } from '@attome/base';
import { humanise } from './setting-names';

/** What kind of definition something is, in words: `stored_query` is "Query". A kind that has no word here is written out as it is. */
export function definitionKind(lang: Pick<LangService, 'translate'>, kind: string): string {
  const key = `definitionKind.${kind}`;
  const word = lang.translate(key);
  return word === key ? humanise(kind) : word;
}

@Pipe({ name: 'definitionKind', standalone: true, pure: false })
export class DefinitionKindPipe implements PipeTransform {
  private readonly lang = inject(LangService);

  transform(kind: string | null | undefined): string {
    return kind ? definitionKind(this.lang, kind) : '';
  }
}
