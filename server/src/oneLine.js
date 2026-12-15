/**
 * A message on one line: runs of spaces and line breaks become one space.
 * The desktop app reads the server's last "[Skima Server]" line as the reason a
 * start failed, and Prisma errors span several lines or start with a line break.
 */
export function oneLine(message) {
  return String(message ?? '').replace(/\s+/g, ' ').trim();
}
