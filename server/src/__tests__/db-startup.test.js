import { describe, it, expect, vi } from 'vitest';
import { prisma, ensureDatabase } from '../db.js';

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
