/**
 * Extracts the trimmed Title for canonical Diagram documents or Agent.Name for Flow drafts.
 * Side-effect-free, bounded, and never reads prompt or configuration payloads.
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
    return typeof parsed.Agent.Name === 'string' && parsed.Agent.Name.trim().length > 0
      ? parsed.Agent.Name.trim()
      : null;
  }
  if (
    typeof parsed.ID === 'string' &&
    parsed.ID.trim().length > 0 &&
    Array.isArray(parsed.Nodes) &&
    Array.isArray(parsed.Edges) &&
    Array.isArray(parsed.Groups) &&
    (parsed.SchemaVersion === undefined || parsed.SchemaVersion === 1 || parsed.SchemaVersion === 2)
  ) {
    return typeof parsed.Title === 'string' && parsed.Title.trim().length > 0
      ? parsed.Title.trim()
      : null;
  }
  return null;
} catch (e) {
  return null;
}
