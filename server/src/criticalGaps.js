/**
 * Critical gaps, the one definition used across the app: a skill marked critical ('C')
 * in the person's role profile whose level is below the required level. Archived
 * (inactive) skills do not count. A critical skill with no level counts as a gap: the
 * caller only asks for people who already have an evaluation.
 */
export const CRITICAL_REQUIRED_LEVEL = 3;

/**
 * @param {Object} roleSkills - { skillId: criticality } from the role profile
 * @param {Map<string, number>} levels - the person's levels, keyed by skill id as a string
 * @param {Set<string>} activeSkillIds - ids, as strings, of the skills that are not archived
 * @returns {string[]} the skill ids that are critical gaps
 */
export function criticalGapSkillIds(roleSkills, levels, activeSkillIds) {
  return Object.entries(roleSkills || {})
    .filter(([skillId, criticality]) => (
      criticality === 'C'
      && activeSkillIds.has(String(skillId))
      && (levels.get(String(skillId)) ?? 0) < CRITICAL_REQUIRED_LEVEL
    ))
    .map(([skillId]) => String(skillId));
}
