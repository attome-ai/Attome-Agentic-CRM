import { describe, expect, it } from 'vitest';

import { STEP_SETTINGS, appOf, appSettings, askedNow, blocksOf, isMissing, withSetting } from './flow-steps';
import type { StepHandlerInfo } from './services/workflow-admin.service';

const asked = (type: string, config: Record<string, unknown>): string[] => askedNow(type, STEP_SETTINGS[type], config).map(one => one.key);
const missing = (type: string, config: Record<string, unknown>): string[] => (
  askedNow(type, STEP_SETTINGS[type], config).filter(one => isMissing(one, config)).map(one => one.key)
);

const MAIL = {
  key: 'marketing.send_email', module: 'marketing', effect: 'external', suspends: false, licensed: true, available: true,
  config_schema: {
    type: 'object', required: ['design_id'],
    properties: { design_id: { type: 'string' }, purpose: { type: 'string' }, on_blocked: { enum: ['skip', 'wait'], default: 'skip' }, tries: { type: 'integer', minimum: 1, maximum: 5 }, more: { type: 'object' } },
  },
} as unknown as StepHandlerInfo;

describe('the settings of a step', () => {
  it('are asked for as far as they apply', () => {
    expect(asked('trigger', {})).toEqual(['trigger_type']);
    expect(asked('trigger', { trigger_type: 'delete' })).toEqual(['trigger_type', 'entity_logicalname']);
    expect(asked('trigger', { trigger_type: 'schedule' })).toEqual(['trigger_type', 'schedule', 'for_each_record_of']);
    // A setting that hangs on one that is not asked for itself is not asked for either.
    expect(asked('trigger', { trigger_type: 'schedule', for_each_record_of: 'v1' })).toContain('overlap');
    expect(asked('trigger', { trigger_type: 'manual', for_each_record_of: 'v1' })).not.toContain('overlap');
    expect(asked('send_notification', { is_global: true })).not.toContain('recipient_user_ref');
  });

  it('of a condition are a rule or a comparison', () => {
    expect(asked('condition', {})).toEqual(['field', 'op', 'value']);
    expect(asked('condition', { op: 'truthy' })).toEqual(['field', 'op']);
    expect(asked('condition', { expression: '' })).toEqual(['expression']);
  });

  it('go when what they hang on changes, and everything else stays', () => {
    const before = { strategy: 'skills', skills: ['Arabic'], team_ref: 't1', note: 'kept' };
    expect(withSetting(STEP_SETTINGS['assign'], before, 'strategy', 'territory')).toEqual({ strategy: 'territory', note: 'kept' });
    expect(withSetting(STEP_SETTINGS['assign'], before, 'strategy', 'least_loaded')).toEqual({ strategy: 'least_loaded', team_ref: 't1', note: 'kept' });
    expect(withSetting(STEP_SETTINGS['assign'], before, 'skills', undefined)).toEqual({ strategy: 'skills', team_ref: 't1', note: 'kept' });
  });

  it('are missed when the step fails without them, or without what does instead', () => {
    expect(missing('send_notification', {})).toEqual(['recipient_user_ref', 'body_text']);
    expect(missing('send_notification', { is_global: true, template_key: 'welcome' })).toEqual([]);
    expect(missing('webhook', { url: '  ' })).toEqual(['url']);
    // What has a usual value is only missing when it was emptied.
    expect(missing('assign', { entity: 'lead' })).toEqual([]);
    expect(missing('map', { mapping: {} })).toEqual(['mapping']);
  });
});

describe('the settings of a step that an app brings', () => {
  it('come from its schema, with what is known of them besides', () => {
    expect(appSettings(MAIL)).toEqual([
      expect.objectContaining({ key: 'design_id', as: 'record', of: 'marketing_email_design', required: true }),
      expect.objectContaining({ key: 'purpose', as: 'purpose', required: false }),
      expect.objectContaining({ key: 'on_blocked', as: 'choice', choices: ['skip', 'wait'], default: 'skip' }),
      expect.objectContaining({ key: 'tries', as: 'number', min: 1, max: 5 }),
      expect.objectContaining({ key: 'more', as: 'json' }),
    ]);
    // Without a schema there is still what is known.
    expect(appSettings({ key: 'marketing.split', config_schema: null }).map(one => one.key)).toEqual(['variants']);
  });

  it('stand first, and are read as they are when the app is gone', () => {
    const node = { type: 'module_step', config: { handler: 'marketing.send_email', config: { design_id: 'd1' } } };
    expect(appOf(node)).toBe('marketing.send_email');
    expect(blocksOf(node, [MAIL]).map(block => [block.step, block.at, block.all.map(one => one.key), block.config])).toEqual([
      ['marketing.send_email', '/config', ['design_id', 'purpose', 'on_blocked', 'tries', 'more'], { design_id: 'd1' }],
      ['module_step', '', ['retry_after_seconds'], node.config],
    ]);
    expect(blocksOf(node, []).map(block => block.all.map(one => one.key))).toEqual([['config', 'retry_after_seconds']]);
    // While it is not known what the apps bring, nothing is said about it.
    expect(blocksOf(node, null).map(block => block.all.map(one => one.key))).toEqual([['retry_after_seconds']]);
    expect(blocksOf({ type: 'wait' }, null)).toEqual([{ step: 'wait', at: '', all: STEP_SETTINGS['wait'], config: null }]);
  });
});
