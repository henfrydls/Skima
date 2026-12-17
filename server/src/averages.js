/**
 * A person's average level: weighted by each skill's importance in their role,
 * critical 3, important 2, desirable 1. Skills not applicable ('N') and skills
 * without a level do not count. A level of 0 ("No Knowledge") is a level and counts. The client's weightedLevel in lib/skillsLogic.js
 * is the same formula.
 */
export const IMPORTANCE_WEIGHTS = { C: 3, I: 2, D: 1 };

/** True when a level was recorded. 0 is a level; null, undefined or a negative value is not. */
export const hasLevel = (nivel) => typeof nivel === 'number' && Number.isFinite(nivel) && nivel >= 0;

/**
 * @param {Iterable<{ nivel: number, criticidad: string }>} entries
 * @returns {number|null} the unrounded average, or null if no skill counts
 */
export function weightedLevel(entries) {
  let sum = 0;
  let weight = 0;
  for (const { nivel, criticidad } of entries) {
    const w = IMPORTANCE_WEIGHTS[criticidad] || 0;
    if (!w || !hasLevel(nivel)) continue;
    sum += nivel * w;
    weight += w;
  }
  return weight > 0 ? sum / weight : null;
}
