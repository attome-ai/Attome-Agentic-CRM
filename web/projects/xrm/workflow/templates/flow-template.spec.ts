import { describe, expect, it } from 'vitest';

import { type FlowTemplate, askedAs, isBlank, placesOf, startValues } from './flow-template';

const TEMPLATE: FlowTemplate = {
  id: 't1', name: 'journey-welcome',
  parameters: [
    { name: 'kind', type: 'entity' }, { name: 'amount', type: 'attribute', of: 'kind' }, { name: 'stage', type: 'attribute' },
    { name: 'mail', type: 'text' }, { name: 'after', type: 'number', default: 86_400 }, { name: 'limit', type: 'number' }, { name: 'purpose', type: 'text', default: 'marketing' },
  ],
  graph: { nodes: [
    { config: { handler: 'marketing.send_email', config: { design_id: '{{ mail }}', purpose: '{{purpose}}' } } },
    { config: { delay_seconds: '{{after}}', note: 'over {{limit}}' } },
  ] },
};
const asked = (name: string) => askedAs(TEMPLATE.parameters?.find(one => one.name === name) as never, TEMPLATE);

describe('what a flow template asks for', () => {
  it('finds the settings a parameter fills by itself', () => {
    expect(placesOf('mail', TEMPLATE.graph)).toEqual(['design_id']);
    expect(placesOf('limit', TEMPLATE.graph)).toEqual([]);
  });

  it('asks for a record where its id is stored, for a wait where seconds are', () => {
    expect(asked('mail')).toEqual({ as: 'record', entity: 'marketing_email_design' });
    expect(asked('purpose')).toEqual({ as: 'text' });
    expect(asked('after')).toEqual({ as: 'seconds' });
    expect(asked('limit')).toEqual({ as: 'number' });
  });

  it('takes a field from the record type it names, else from the only one', () => {
    expect([asked('amount'), asked('stage')]).toEqual([{ as: 'attribute', of: 'kind' }, { as: 'attribute', of: 'kind' }]);
  });

  it('starts with what the template proposes', () => {
    expect(startValues(TEMPLATE)).toEqual({ after: 86_400, purpose: 'marketing' });
    expect([isBlank(''), isBlank([]), isBlank(null), isBlank(0), isBlank(false)]).toEqual([true, true, true, false, false]);
  });
});
