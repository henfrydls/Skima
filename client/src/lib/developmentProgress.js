// Progress of development goals and plans. A skipped action is not pending work, so it
// counts neither as done nor as remaining: it is left out of both sides of the ratio.

export const countableActions = (actions = []) => actions.filter((a) => a.status !== 'skipped');

const ratio = (completed, total) => ({
  completed,
  total,
  percent: total > 0 ? Math.round((completed / total) * 100) : 0,
});

// A goal whose actions are all skipped has nothing left to do: it is done (100%), as
// GET /development-plans/:id/progress says (#197). A goal with no actions at all is not.
const onlySkipped = (actions = []) => actions.length > 0 && countableActions(actions).length === 0;

export function goalProgress(actions = []) {
  const countable = countableActions(actions);
  const progress = ratio(countable.filter((a) => a.status === 'completed').length, countable.length);
  return onlySkipped(actions) ? { ...progress, percent: 100 } : progress;
}

/** The goals that count: a cancelled goal is left out of plan progress and of the goals total (#197). */
export const countableGoals = (goals = []) => goals.filter((g) => g.status !== 'cancelled');

/**
 * Plan progress is the average of its countable goals' progress, so each goal weighs
 * the same whatever its number of actions, as GET /development-plans/:id/progress
 * computes it. `completed` and `total` still count the countable actions of those goals,
 * for the "x/y actions" figures shown next to it.
 */
export function planProgress(goals = []) {
  const perGoal = countableGoals(goals).map((goal) => goalProgress(goal.actions));
  const completed = perGoal.reduce((sum, g) => sum + g.completed, 0);
  const total = perGoal.reduce((sum, g) => sum + g.total, 0);
  const percent = perGoal.length > 0
    ? Math.round(perGoal.reduce((sum, g) => sum + g.percent, 0) / perGoal.length)
    : 0;
  return { completed, total, percent };
}

/** All countable actions completed, and at least one of them; or all actions skipped. */
export function isGoalDone(actions = []) {
  if (onlySkipped(actions)) return true;
  const { completed, total } = goalProgress(actions);
  return total > 0 && completed === total;
}
