import { describe, expect, it } from 'vitest';
import { dueState, isForToday, workIcon, workLink } from './work-item';

const NOW = new Date(2027, 3, 1, 10, 0);
const at = (hour: number, minute = 0, day = 1) => new Date(2027, 3, day, hour, minute);

describe('an item of My work', () => {
  it('is for today when it is due before midnight, or waits already', () => {
    expect(isForToday({ due_date: at(23, 59).toISOString() }, NOW)).toBe(true);
    expect(isForToday({ due_date: at(0, 0, 2).toISOString() }, NOW)).toBe(false);
    expect(isForToday({ since: at(8, 0, 1).toISOString() }, NOW)).toBe(true);
    expect(isForToday({}, NOW)).toBe(false);
  });

  it('knows how close its time is', () => {
    expect([at(9), at(10, 30), at(16), at(9, 0, 3)].map(due => dueState(due.getTime(), NOW))).toEqual(['late', 'soon', 'today', 'later']);
  });

  it('opens where it is dealt with', () => {
    expect(workLink({ provider: 'approvals', source_entity: 'approval_request', record_id: '7' })).toEqual({ path: ['/xrm/my-work/approvals', '7'], query: {} });
    expect(workLink({ provider: 'activities', source_entity: 'activity', record_id: '7' })).toEqual({ path: ['/xrm/entity', 'activity', 'form'], query: { id: '7' } });
    expect(workLink({ provider: 'project', source_entity: 'project_timesheet', record_id: '7' })).toEqual({ path: ['/xrm/project/timesheet/week'], query: { sheet: '7' } });
  });

  it('has the icon of its kind, else of where it comes from', () => {
    expect(workIcon({ provider: 'activities', kind: 'call' })).toBe('las la-phone');
    expect(workIcon({ provider: 'project', kind: 'timesheet' })).toBe('las la-clock');
    expect(workIcon({ provider: 'service', kind: null })).toBe('las la-ticket-alt');
    expect(workIcon({ provider: 'something_new' })).toBe('las la-tasks');
  });
});
