/**
 * Extracts the effective page count for canonical Diagram documents (always 1 for Flow drafts).
 */
try {
  const MAX_INPUT_CHARS = 24 * 1024 * 1024;
  if (typeof content !== 'string' || content.length === 0 || content.length > MAX_INPUT_CHARS) {
    return null;
  }
  const parsed = JSON.parse(content);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  if (
    parsed.SchemaVersion === 1 &&
    parsed.Kind === 'Flow' &&
    parsed.Agent &&
    typeof parsed.Agent === 'object' &&
    !Array.isArray(parsed.Agent) &&
    parsed.StepsByID &&
    typeof parsed.StepsByID === 'object' &&
    !Array.isArray(parsed.StepsByID) &&
    parsed.PathsByID &&
    typeof parsed.PathsByID === 'object' &&
    !Array.isArray(parsed.PathsByID)
  ) {
    return 1;
  }
  if (
    typeof parsed.ID === 'string' &&
    parsed.ID.trim().length > 0 &&
    Array.isArray(parsed.Nodes) &&
    Array.isArray(parsed.Edges) &&
    Array.isArray(parsed.Groups) &&
    (parsed.SchemaVersion === undefined || parsed.SchemaVersion === 1 || parsed.SchemaVersion === 2)
  ) {
    return Array.isArray(parsed.Pages) && parsed.Pages.length > 0 ? parsed.Pages.length : 1;
  }
  return null;
} catch (e) {
  return null;
}
