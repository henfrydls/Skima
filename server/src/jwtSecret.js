import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { dataDirectory } from './db.js';

/**
 * JWT Secret management — unique per installation.
 *
 * Priority:
 * 1. JWT_SECRET env var (CI, custom deployments)
 * 2. .jwt-secret file next to the database (dataDirectory: the desktop's app data,
 *    Docker's volume, server/prisma in development)
 * 3. Generate new secret and persist it
 */
function getSecretPath() {
  return join(dataDirectory(), '.jwt-secret');
}

function loadOrCreateSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }

  const secretPath = getSecretPath();

  if (existsSync(secretPath)) {
    return readFileSync(secretPath, 'utf-8').trim();
  }

  const secret = randomBytes(64).toString('hex');
  writeFileSync(secretPath, secret, 'utf-8');
  console.log('[Skima Server] Generated new JWT secret.');
  return secret;
}

export const JWT_SECRET = loadOrCreateSecret();
