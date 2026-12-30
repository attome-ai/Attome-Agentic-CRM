import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { xrmAr } from '@attome/xrm/core/i18n-ar';
import { xrmEnRest } from '@attome/xrm/core/i18n-en/rest';
import { describe, expect, it } from 'vitest';

import { NODE_TYPES, STEP_GROUPS, STEP_ICONS, STEP_SETTINGS } from './flow-steps';

// `flow-steps.ts` mirrors two things the engine decides: which ways in and out
// a step has (`node_types.rs`) and which settings its executor reads. When one
// of them changes, nothing here would fail by itself: the drawing would refuse
// a line the engine takes, or a setting could not be given at all. So this
// reads the Rust, in both directions, and looks for the words of all of it.

/** The functions that read the settings of each type of step. */
const READ_BY: Readonly<Record<string, readonly string[]>> = {
  trigger: ['rebuild_entry_rows', 'entry_condition', 'record_view', 'skips_overlap'],
  condition: ['eval_condition', 'expression_of'],
  create_record: ['execute_entity_write'],
  update_record: ['execute_entity_write', 'update_by_rule'],
  restore_record: ['execute_restore_record'],
  duplicate_check: ['execute_duplicate_check'],
  assign: ['execute_assign'],
  send_notification: ['execute_send_notification'],
  approval: ['execute_approval'],
  wait: ['execute_wait', 'wait_until', 'wait_base'],
  wait_for_event: ['execute_wait_for_event', 'wait_until', 'wait_base'],
  sub_workflow: ['execute_sub_workflow'],
  for_each: ['execute_for_each', 'for_each_batch_size'],
  webhook: ['execute_webhook'],
  // A step that is held back reads how long it waits when its outcome is written.
  module_step: ['execute_module_step', 'module_step_handler', 'step_node_outcome'],
  connector: ['connector_target'],
  custom_action: ['execute_custom_action', 'custom_action_id'],
  map: ['map_output'],
  join: ['join_mode_and_threshold'],
  route: ['execute_route'],
  agent_step: ['execute_agent_step', 'agent_step_risk_ceiling', 'agent_step_allowed_action_ids'],
};

// The tests run in `web/`.
const engine = (file: string): string => readFileSync(resolve(process.cwd(), `../crates/engine/attome-workflow/src/${file}.rs`), 'utf-8');

/** Every function of the files by its name; a helper that follows one is taken for a part of it, which can only add a setting. */
function bodies(...files: string[]): ReadonlyMap<string, string> {
  return new Map(files.flatMap(file => {
    const text = engine(file);
    const starts = [...text.matchAll(/^(?:pub(?:\(crate\))? )?(?:async )?fn (\w+)/gm)];
    return starts.map((start, i): [string, string] => [start[1], text.slice(start.index, starts[i + 1]?.index)]);
  }));
}

const catalogs = Object.entries({ English: xrmEnRest, Arabic: xrmAr });
const wordsAt = (catalog: unknown, key: string): unknown => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalog);
/** The keys that no catalog, or only one of them, has words for. */
const unsaid = (keys: readonly (readonly string[])[]): string[] => catalogs.flatMap(([language, catalog]) => (
  keys.filter(either => !either.some(key => typeof wordsAt(catalog, key) === 'string')).map(either => `${language}: ${either[0]}`)
));

describe('the steps of a flow and the engine', () => {
  const functions = bodies('scheduler', 'trigger_index', 'schedule_trigger', 'condition', 'node_types');

  it('have the same ways in and out', () => {
    const source = engine('node_types');
    const names = new Map([...source.matchAll(/Self::(\w+) => "(\w+)",/g)].map(([, variant, name]) => [variant, name]));
    const ports = (from: string, to: string) => new Map([...source.slice(source.indexOf(from), source.indexOf(to)).matchAll(/Self::(\w+) => &\[([\s\S]*?)\],\n/g)].map(([, variant, list]) => [
      names.get(variant), [...list.matchAll(/\("(\w+)", PortType::(\w+)(?:, (true|false))?\)/g)].map(([, name, type, required]) => `${name} ${type.replace(/(?!^)([A-Z])/g, '_$1').toLowerCase()}${required === 'true' ? ' needed' : ''}`),
    ]));
    const [inputs, outputs] = [ports('pub fn input_ports', 'pub fn output_ports'), ports('pub fn output_ports', 'pub fn capability')];
    const here = NODE_TYPES.map(({ type, inputs: ins, outputs: outs }) => ({
      type, in: ins.map(port => `${port.name} ${port.portType}${port.required ? ' needed' : ''}`), out: outs.map(port => `${port.name} ${port.portType}`),
    }));

    expect(inputs.size).toBe(NODE_TYPES.length);
    expect(here).toEqual(here.map(({ type }) => ({ type, in: inputs.get(type), out: outputs.get(type) })));
  });

  it('ask for every setting that is read, and for no other', () => {
    for (const [type, readers] of Object.entries(READ_BY)) {
      const read = readers.flatMap(name => {
        const body = functions.get(name);
        if (!body) throw new Error(`attome-workflow has no function ${name}`);
        const keys = [...body.matchAll(/config\s*\.\s*get\("(\w+)"\)/g)].map(match => match[1]);
        if (!keys.length) throw new Error(`${name} reads no setting`);
        return keys;
      });
      expect(STEP_SETTINGS[type].map(one => one.key).sort(), type).toEqual([...new Set(read)].sort());
    }
    // Splitting is all a split does.
    expect(NODE_TYPES.map(one => one.type).filter(type => !(type in READ_BY))).toEqual(['split']);
  });
});

describe('the steps of a flow', () => {
  const settings = Object.entries(STEP_SETTINGS).flatMap(([type, all]) => all.map(one => ({ ...one, type, all })));

  it('can all be added, but the one of an agent, and have an icon', () => {
    // An app's own steps are added one by one.
    expect([...STEP_GROUPS.flatMap(group => group.types), 'module_step', 'agent_step'].sort()).toEqual(NODE_TYPES.map(one => one.type).sort());
    expect(NODE_TYPES.filter(one => !STEP_ICONS[one.type])).toEqual([]);
  });

  it('are said in both languages, with their settings and choices', () => {
    const ports = NODE_TYPES.flatMap(one => one.inputs.map(port => port.name));
    expect(unsaid([
      ...NODE_TYPES.map(({ type }) => [`workflowNodeType.${type}`]),
      ...NODE_TYPES.filter(({ type }) => type !== 'module_step').map(({ type }) => [`flowSteps.explains.${type}`]),
      ...STEP_GROUPS.map(({ key }) => [`flowSteps.group.${key}`]),
      ...ports.map(port => [`flowSteps.takes.${port}`, 'flowWords.comesIn']),
      ...settings.map(({ type, key }) => [`flowSteps.ask.${type}.${key}`, `flowSteps.ask.any.${key}`]),
      // How a web address is called stands for itself: POST, GET.
      ...settings.filter(({ key }) => key !== 'method').flatMap(({ type, key, choices = [] }) => choices.map(choice => [`flowSteps.is.${type}.${key}.${choice}`])),
    ])).toEqual([]);
  });

  it('have a usual choice among the choices, and hang on settings that exist', () => {
    for (const { type, key, as, choices = [], default: usual, when, or, all } of settings) {
      if (as === 'choice') expect(choices, `${type}.${key}`).toContain(usual);
      if (or) expect(all.map(one => one.key), `${type}.${key}`).toContain(or);
      if (!when) continue;
      const gate = all.find(one => one.key === when.key);
      expect(gate, `${type}.${key} hangs on ${when.key}`).toBeDefined();
      const can = gate?.choices ?? (gate?.as === 'yes' ? ['true', 'false'] : []);
      expect([...when.is ?? [], ...when.isNot ?? []].filter(value => !can.includes(value)), `${type}.${key}`).toEqual([]);
    }
  });
});
