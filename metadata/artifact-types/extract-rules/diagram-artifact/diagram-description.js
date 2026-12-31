/**
 * Extracts the trimmed Description for canonical Diagram documents.
 * Always returns null for Flow drafts so Workflow version descriptions stay intact.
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
  if (parsed.Kind === 'Flow' && parsed.StepsByID && typeof parsed.StepsByID === 'object') {
    return null;
  }
  if (
    typeof parsed.ID === 'string' &&
    parsed.ID.trim().length > 0 &&
    Array.isArray(parsed.Nodes) &&
    Array.isArray(parsed.Edges) &&
    Array.isArray(parsed.Groups) &&
    (parsed.SchemaVersion === undefined || parsed.SchemaVersion === 1 || parsed.SchemaVersion === 2)
  ) {
    return typeof parsed.Description === 'string' && parsed.Description.trim().length > 0
      ? parsed.Description.trim()
      : null;
  }
  return null;
} catch (e) {
  return null;
}
