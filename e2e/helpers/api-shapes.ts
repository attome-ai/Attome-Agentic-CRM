import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Answers in the shape the server really sends, built from the API document
 * (`openapi.json`, regenerated with every route or wire type that changes).
 * A page therefore meets the object, the array or the page of a list it was
 * written for, without anyone copying shapes into the tests.
 */

interface Schema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  allOf?: Schema[];
  oneOf?: Schema[];
  anyOf?: Schema[];
  minimum?: number;
}
interface Operation { responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> }
interface ApiDocument { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, Schema> } }

/** `empty`: every list is empty and whatever may be missing is; `one`: one entry in each list, and every value given. */
export type Filling = 'empty' | 'one';

const DAY = '2026-11-20';
const FORMATS: Record<string, string> = {
  uuid: '00000000-0000-7000-8000-0000000000aa', 'date-time': `${DAY}T09:00:00Z`, date: DAY, email: 'person@example.test', uri: 'https://example.test/',
};
/** Deeper than any page reads, and the end of a schema that contains itself. */
const DEEPEST = 9;

let read: ApiDocument | undefined;
const api = (): ApiDocument => (read ??= JSON.parse(readFileSync(join(__dirname, '..', '..', 'openapi.json'), 'utf8')) as ApiDocument);

const isNull = (schema: Schema): boolean => schema.type === 'null';

function sample(schema: Schema | undefined, filling: Filling, depth: number): unknown {
  if (!schema || depth > DEEPEST) return null;
  if (schema.$ref) return sample(api().components.schemas[schema.$ref.split('/').pop() ?? ''], filling, depth + 1);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map(part => sample(part, filling, depth))) as unknown;
  const choices = schema.oneOf ?? schema.anyOf;
  if (choices) return filling === 'empty' && choices.some(isNull) ? null : sample(choices.find(choice => !isNull(choice)), filling, depth);
  const types = [schema.type ?? (schema.properties ? 'object' : [])].flat();
  if (filling === 'empty' && types.includes('null')) return null;
  switch (types.find(type => type !== 'null')) {
    case 'object': {
      const names = filling === 'one' ? Object.keys(schema.properties ?? {}) : schema.required ?? [];
      return Object.fromEntries(names.map(name => [name, sample(schema.properties?.[name], filling, depth + 1)]));
    }
    case 'array': return filling === 'one' ? [sample(schema.items, filling, depth + 1)] : [];
    case 'string': return FORMATS[schema.format ?? ''] ?? (filling === 'one' ? 'Sample' : '');
    case 'integer': case 'number': return Math.max(schema.minimum ?? 0, filling === 'one' ? 1 : 0);
    case 'boolean': return filling === 'one';
    default: return null;
  }
}

/** The path of the document that a request's path is an example of; one without a placeholder comes first. */
function documented(path: string): Record<string, Operation> | undefined {
  const { paths } = api();
  if (paths[path]) return paths[path];
  const parts = path.split('/');
  const fits = Object.keys(paths).filter(one => {
    const wanted = one.split('/');
    return wanted.length === parts.length && wanted.every((part, at) => part === parts[at] || (part.startsWith('{') && part.endsWith('}')));
  });
  fits.sort((a, b) => a.split('{').length - b.split('{').length);
  return paths[fits[0] ?? ''];
}

/** One record of any type: its fields come from the model, so the document cannot name them. */
const RECORD = /^\/api\/v1\/[a-z_]+\/([0-9a-f-]{36})$/;

/** What the server answers to this request, or undefined where the document does not say. */
export function answerOf(method: string, path: string, filling: Filling = 'empty'): unknown {
  const responses = documented(path)?.[method.toLowerCase()]?.responses ?? {};
  const schema = (responses['200'] ?? responses['201'] ?? responses['202'])?.content?.['application/json']?.schema;
  if (schema && Object.keys(schema).length) return sample(schema, filling, 0);
  const id = method === 'GET' ? RECORD.exec(path)?.[1] : undefined;
  return id && { id, row_version: 1, data: { id } };
}
