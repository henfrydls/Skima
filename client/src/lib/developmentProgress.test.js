import { describe, it, expect } from 'vitest';
import { countableActions, countableGoals, goalProgress, planProgress, isGoalDone } from './developmentProgress';

const a = (status) => ({ status });

describe('developmentProgress', () => {
  it('leaves skipped actions out of both sides of the ratio', () => {
    const actions = [a('completed'), a('completed'), a('skipped'), a('not_started'), a('in_progress')];
    expect(countableActions(actions)).toHaveLength(4);
    expect(goalProgress(actions)).toEqual({ completed: 2, total: 4, percent: 50 });
  });

  it('5 completed + 1 skipped is a done goal at 100%', () => {
    const actions = [...Array(5)].map(() => a('completed')).concat(a('skipped'));
    expect(goalProgress(actions).percent).toBe(100);
    expect(isGoalDone(actions)).toBe(true);
  });

  it('a goal with no actions is at 0% and not done', () => {
    expect(goalProgress([]).percent).toBe(0);
    expect(isGoalDone([])).toBe(false);
    expect(isGoalDone(undefined)).toBe(false);
  });

  // #197: nothing is left to do, as GET /development-plans/:id/progress says.
  it('a goal whose actions are all skipped is done at 100%', () => {
    expect(goalProgress([a('skipped'), a('skipped')])).toEqual({ completed: 0, total: 0, percent: 100 });
    expect(isGoalDone([a('skipped')])).toBe(true);
  });

  it('cancelled goals are left out of plan progress, as on the server (#197)', () => {
    const goals = [
      { status: 'in_progress', actions: [a('completed'), a('not_started')] },
      { status: 'cancelled', actions: [a('not_started'), a('not_started')] },
    ];
    expect(planProgress(goals)).toEqual({ completed: 1, total: 2, percent: 50 });
    expect(countableGoals(goals)).toHaveLength(1);
  });

  // Skipped actions are left out of the action counts, like each goal does. The percent
  // is the mean of the goals: 47% (9/19) and 0% (0/1) give 24%, not 45% (9/20).
  it('the plan percent is the mean of its goals, the action counts exclude skipped ones', () => {
    const goals = [
      { actions: [...Array(9)].map(() => a('completed')).concat(...Array(10).fill(a('not_started'))) },
      { actions: [a('not_started'), a('skipped')] },
    ];
    expect(planProgress(goals)).toEqual({ completed: 9, total: 20, percent: 24 });
  });

  it('every goal weighs the same, whatever its number of actions', () => {
    const goals = [
      { actions: [a('completed')] },
      { actions: [...Array(9)].map(() => a('not_started')) },
    ];
    expect(planProgress(goals).percent).toBe(50);
  });

  it('a goal with all actions skipped counts as done in the plan', () => {
    const goals = [
      { actions: [a('skipped'), a('skipped')] },
      { actions: [a('not_started')] },
    ];
    expect(planProgress(goals)).toEqual({ completed: 0, total: 1, percent: 50 });
  });

  it('handles goals without an actions array', () => {
    expect(planProgress([{}, { actions: [a('completed')] }])).toEqual({ completed: 1, total: 1, percent: 50 });
    expect(planProgress()).toEqual({ completed: 0, total: 0, percent: 0 });
  });
});
