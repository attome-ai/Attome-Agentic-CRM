import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import { parseAmount } from '@attome/base/ui';
import { ChoiceOptions, FieldSchema } from '@attome/xrm';
import { Observable, map } from 'rxjs';

/**
 * What the assistant would put in a field whose builder told it how
 * (`options.ai`). It only proposes: nothing is saved here.
 */
@Injectable({ providedIn: 'root' })
export class FieldSuggestionService {
  private readonly sdk = inject(SdkService);

  /** The proposed text; null when it had nothing to propose. */
  suggest(entity: string, recordId: string, field: string): Observable<string | null> {
    return this.sdk.post<{ status: string; result?: { suggestion?: unknown } | null }>('/api/v1/actions/record.ai_field/invoke', {
      body: { args: { entity, record_id: recordId, field } },
    }).pipe(map(answer => {
      const text = answer.status === 'completed' ? answer.result?.suggestion : null;
      return typeof text === 'string' && text.trim() ? text.trim() : null;
    }));
  }
}

const HTML: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/** A proposed text as the field stores it; undefined when it does not fit the field. */
export function suggestedValue(field: Pick<FieldSchema, 'field_type' | 'options'>, text: string): unknown {
  switch (field.field_type) {
    case 'text': return text;
    case 'rich_text':
      return text.split(/\n{2,}/).map(part => `<p>${part.replace(/[&<>]/g, c => HTML[c]).replace(/\n/g, '<br>')}</p>`).join('');
    case 'number':
    case 'currency': return parseAmount(text) ?? undefined;
    case 'date': return /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
    case 'bool': return /^(?:yes|true|نعم)\b/i.test(text) || text === 'نعم' ? true : /^(?:no|false)\b/i.test(text) || text === 'لا' ? false : undefined;
    case 'choice': {
      const { choices = [], option_labels: labels, multi } = (field.options ?? {}) as Partial<ChoiceOptions>;
      const find = (word: string) => choices.find(code =>
        [code, code.replace(/_/g, ' '), labels?.[code] ?? ''].some(known => known.toLowerCase() === word.trim().toLowerCase()));
      if (!multi) return find(text);
      const found = text.split(/[,،\n]/).map(find).filter(code => code !== undefined);
      return found.length ? found : undefined;
    }
    default: return undefined;
  }
}
