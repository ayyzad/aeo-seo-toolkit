/** Keep the brief's opening scan-friendly without changing its evidence. */

function readoutBounds(markdown: string): { start: number; end: number } | undefined {
  const heading = /^## Executive readout[ \t]*\r?$/m.exec(markdown);
  if (!heading) return undefined;
  const start = heading.index + heading[0].length;
  const nextHeading = /^## /m.exec(markdown.slice(start));
  return { start, end: nextHeading ? start + nextHeading.index : markdown.length };
}

export function executiveReadout(markdown: string): string | undefined {
  const bounds = readoutBounds(markdown);
  return bounds ? markdown.slice(bounds.start, bounds.end).trim() : undefined;
}

export function executiveReadoutNeedsRepair(markdown: string): boolean {
  const content = executiveReadout(markdown);
  if (!content) return true;
  const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.length < 4 || lines.length > 6 || lines.some((line) => !line.startsWith('- '));
}

export function replaceExecutiveReadout(markdown: string, bullets: string): string {
  const bounds = readoutBounds(markdown);
  if (!bounds) throw new Error('Brief has no Executive readout heading; no file was written.');
  const replacement = `${markdown.slice(0, bounds.start)}\n\n${bullets.trim()}\n\n${markdown.slice(bounds.end).trimStart()}`;
  if (executiveReadoutNeedsRepair(replacement)) {
    throw new Error('Claude could not format the executive readout as 4–6 bullets; no file was written.');
  }
  return replacement;
}
