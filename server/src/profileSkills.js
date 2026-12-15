/**
 * A role profile's `skills`: stored as a JSON string of { skillId: criticality }.
 * A value that is not valid JSON, or not an object, reads as no requirements
 * instead of breaking every page that reads profiles (#168).
 */
export function readProfileSkills(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/** Whether a stored `skills` value is a JSON object, as imports must provide. */
export function isValidProfileSkills(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = JSON.parse(value);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}
