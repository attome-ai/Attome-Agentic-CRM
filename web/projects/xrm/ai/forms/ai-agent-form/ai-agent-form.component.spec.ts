import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { testChoice, testField, testLink } from '../../../testing/list';
import { openInTest } from '../../../testing/page';
import { recordProviders } from '../../../testing/record';
import { AiAgentFormComponent } from './ai-agent-form.component';

async function open(names: string[], id: string | null = 'r1') {
  const every = [testField('name'), testChoice('retrieval_mode', ['tool_invoked', 'pre_retrieved']), testLink('policy_ref', 'ai_agent_policy')];
  const record = recordProviders({ entity: 'ai_agent', name: 'Agent', fields: every.filter(one => names.includes(one.name)), data: { name: 'Reception', retrieval_mode: 'pre_retrieved' } });
  TestBed.configureTestingModule({ providers: record.providers });
  return { ...record, ...await openInTest(AiAgentFormComponent, { name: 'ai_agent', id }) };
}

describe('The form of an agent', () => {
  // regression: nobody could choose an agent's policy.
  it('offers the policy, and says that a change of how it looks things up comes with the next conversation', async () => {
    const page = await open(['name', 'retrieval_mode', 'policy_ref']);
    expect(page.page.textContent).toContain('aiAgentForm.mayHint');
    expect(page.page.textContent).toContain('aiAgentForm.knowledgeHint');
  });

  it('leaves out what this deployment’s agents do not have', async () => {
    const page = await open(['name']);
    expect(page.page.textContent).not.toContain('aiAgentForm.knowledgeHint');
    expect(page.page.textContent).not.toContain('aiAgentForm.mayHint');
  });

  it('reads the other tabs only when they are opened, and not before the agent is saved', async () => {
    const page = await open(['name']);
    expect(page.asked.some(path => path.includes('/autonomy'))).toBe(false);
    const tab = [...page.page.querySelectorAll<HTMLElement>('[role="tab"]')].find(one => one.textContent?.includes('aiAutonomy.tab'));
    tab?.click();
    await page.settle();
    expect(page.asked).toContain('/api/v1/admin/ai/agents/r1/autonomy');
  });

  it('says so on a new one', async () => {
    const page = await open(['name'], null);
    const tab = [...page.page.querySelectorAll<HTMLElement>('[role="tab"]')].find(one => one.textContent?.includes('aiTrial.tab'));
    tab?.click();
    await page.settle();
    expect(page.page.textContent).toContain('aiAutonomy.saveFirst');
    expect(page.has('xrm-ai-agent-trial')).toBe(false);
  });
});
