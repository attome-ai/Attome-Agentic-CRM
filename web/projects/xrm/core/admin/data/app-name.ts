import type { LangService } from '@attome/base';

import { humanise } from './setting-names';

type Translate = Pick<LangService, 'translate'>;

/** An app or a module by the name it has in the code (`customer-service`), as people call it. The platform itself is Attome. */
export function appName(scope: string, lang: Translate): string {
  if (!scope || scope === 'platform') {
    const product = lang.translate('ui.product');
    return product === 'ui.product' ? 'Attome' : product;
  }
  const key = `moduleName.${scope.replaceAll('-', '_')}`;
  const word = lang.translate(key);
  return word === key ? humanise(scope) : word;
}

/** Whose change it is: Attome's, an app's, the project's or one made here. */
export function originName(layer: string, scope: string, lang: Translate): string {
  return layer === 'platform' || layer === 'product' ? appName(layer === 'platform' ? '' : scope, lang) : lang.translate(`changesets.layer.${layer}`);
}
