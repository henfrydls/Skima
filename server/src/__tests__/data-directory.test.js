import { describe, it, expect, afterEach } from 'vitest';
import { join, resolve } from 'path';
import { dataDirectory, getBackupSnapshotDir } from '../db.js';

// The JWT secret and pre-restore snapshots live next to the database. In Docker that
// is the volume (an absolute DATABASE_URL), so they survive a new container.
describe('dataDirectory', () => {
  const saved = { url: process.env.DATABASE_URL, snap: process.env.BACKUP_SNAPSHOT_DIR };

  afterEach(() => {
    process.env.DATABASE_URL = saved.url;
    if (saved.snap === undefined) delete process.env.BACKUP_SNAPSHOT_DIR;
    else process.env.BACKUP_SNAPSHOT_DIR = saved.snap;
  });

  it('is the folder of an absolute DATABASE_URL (Docker: the volume)', () => {
    process.env.DATABASE_URL = 'file:/app/data/skills.db';
    expect(dataDirectory()).toBe('/app/data');
  });

  it('keeps server/prisma for a relative DATABASE_URL (development)', () => {
    process.env.DATABASE_URL = 'file:./prisma/skills.db';
    expect(dataDirectory()).toBe(resolve(process.cwd(), 'prisma'));
  });

  it('puts pre-restore snapshots there', () => {
    delete process.env.BACKUP_SNAPSHOT_DIR;
    process.env.DATABASE_URL = 'file:/app/data/skills.db';
    expect(getBackupSnapshotDir()).toBe(join('/app/data', 'pre-restore-snapshots'));
  });
});
