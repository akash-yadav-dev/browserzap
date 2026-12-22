/**
 * Text kept short for a result: one line, whitespace collapsed, cut to `max` characters with an ellipsis.
 */
export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
