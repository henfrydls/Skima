import { describe, it, expect, vi } from 'vitest';
import { prisma, ensureDatabase } from '../db.js';
import { oneLine } from '../oneLine.js';

// A failed schema step must stop the start-up, not be logged and ignored.
describe('ensureDatabase', () => {
  // No restoreAllMocks: the Prisma client is a proxy and loses the method when the
  // spy is removed. A *Once mock falls back to the real method by itself.
  it('rejects with the reason when a schema statement fails', async () => {
    vi.spyOn(prisma, '$executeRawUnsafe').mockRejectedValueOnce(new Error('database disk image is malformed'));

    await expect(ensureDatabase()).rejects.toThrow('could not prepare the database: database disk image is malformed');
  });

  it('resolves when every statement succeeds', async () => {
    await expect(ensureDatabase()).resolves.toBeUndefined();
  });
});

// The desktop app keeps only the last "[Skima Server]" line: the reason must be on it.
describe('the start-up failure line', () => {
  it('keeps a multi-line Prisma reason on one line', async () => {
    const prismaError = new Error('\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\n  Error code: 14\n  unable to open database file');
    vi.spyOn(prisma, '$executeRawUnsafe').mockRejectedValueOnce(prismaError);

    const err = await ensureDatabase().catch((e) => e);
    const line = `[Skima Server] Failed to start: ${oneLine(err.message)}`;

    expect(line).not.toContain('\n');
    expect(line).toBe('[Skima Server] Failed to start: could not prepare the database: Invalid `prisma.$executeRawUnsafe()` invocation: Error code: 14 unable to open database file');
  });

  it('handles a missing message', () => {
    expect(oneLine(undefined)).toBe('');
  });
});
