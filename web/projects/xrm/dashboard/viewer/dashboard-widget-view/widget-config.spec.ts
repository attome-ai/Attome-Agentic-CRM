import { describe, expect, it } from 'vitest';
import { chartKindOf, drillLevels, variableNames, widgetConfig } from './widget-config';

describe('the settings of a widget', () => {
  it('are nothing when they cannot be read', () => {
    expect(widgetConfig('{"content":"Hello"}')).toEqual({ content: 'Hello' });
    expect([widgetConfig('not json'), widgetConfig('[1]'), widgetConfig(''), widgetConfig(null)]).toEqual([null, null, null, null]);
    expect(variableNames('["status", "", 3]')).toEqual(['status']);
    expect(variableNames('{"status":1}')).toEqual([]);
  });

  // regression: the clicked bar was handed to a level it does not belong to.
  it('have levels only when these begin with the group of the chart', () => {
    const config = { drill_levels: [{ attribute: 'closed_on', grain: 'quarter' as const }, { attribute: 'status' }] };
    expect(drillLevels(config, { field: 'closed_on', bucket: 'quarter' })).toHaveLength(2);
    expect(drillLevels(config, { field: 'closed_on', bucket: 'month' })).toEqual([]);
    expect(drillLevels(config, { field: 'status' })).toEqual([]);
    expect(drillLevels(null, { field: 'status' })).toEqual([]);
  });

  it('name a chart only by a kind there is', () => {
    expect(chartKindOf('chart_stacked_bar')).toBe('stacked_bar');
    expect(chartKindOf('table')).toBeNull();
    expect(chartKindOf(null)).toBeNull();
  });
});
