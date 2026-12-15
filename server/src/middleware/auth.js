import { createHmac } from 'crypto';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../jwtSecret.js';
import { prisma } from '../db.js';

/**
 * A short keyed fingerprint of the stored admin password (its hash, or nothing).
 *
 * Every token carries the fingerprint of the password it was issued under, and is
 * only accepted while it still matches. Setting, changing or removing the password,
 * or leaving the demo with a new one, therefore ends every earlier session. Keyed
 * with the JWT secret so the token says nothing about the stored hash.
 */
export function passwordStamp(adminPassword) {
  return createHmac('sha256', JWT_SECRET).update(adminPassword ?? '').digest('base64url').slice(0, 22);
}

/**
 * Issue an admin token bound to the given stored password (hash or null).
 */
export function issueToken(adminPassword, expiresIn = '24h') {
  return jwt.sign(
    { role: 'admin', loginTime: new Date().toISOString(), pwd: passwordStamp(adminPassword) },
    JWT_SECRET,
    { expiresIn }
  );
}

/**
 * Verify a token against the current password. Resolves to the decoded payload;
 * throws jwt's own errors, or one named SessionEndedError when the password
 * changed after the token was issued.
 */
export async function verifyToken(token) {
  const decoded = jwt.verify(token, JWT_SECRET);
  const config = await prisma.systemConfig.findFirst();
  if (decoded.pwd !== passwordStamp(config?.adminPassword)) {
    const err = new Error('session ended by a password change');
    err.name = 'SessionEndedError';
    throw err;
  }
  return decoded;
}

function bearerToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return authHeader.split(' ')[1];
}

/**
 * Auth middleware - verifies the JWT from the Authorization header.
 * When no password is configured, allows access without token.
 * Usage: app.post('/protected-route', authMiddleware, handler)
 */
export async function authMiddleware(req, res, next) {
  const token = bearerToken(req);

  // If no Bearer token, check if password is configured
  if (!token) {
    try {
      const config = await prisma.systemConfig.findFirst();
      if (!config?.adminPassword) {
        // No password set — allow access without auth
        req.user = { role: 'admin' };
        return next();
      }
    } catch {
      // DB error — fall through to require auth
    }
    return res.status(401).json({
      message: 'No autorizado. Inicia sesión para continuar.',
      code: 'AUTH_REQUIRED'
    });
  }

  try {
    req.user = await verifyToken(token);
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        message: 'Sesión expirada. Por favor inicia sesión de nuevo.',
        code: 'TOKEN_EXPIRED'
      });
    }
    if (error.name === 'SessionEndedError') {
      return res.status(401).json({
        message: 'The admin password changed. Sign in again.',
        code: 'SESSION_ENDED'
      });
    }
    return res.status(401).json({
      message: 'Token inválido.',
      code: 'INVALID_TOKEN'
    });
  }
}

/**
 * Whether the request carries a token that is valid for the current password.
 */
export async function hasValidToken(req) {
  const token = bearerToken(req);
  if (!token) return false;
  try {
    await verifyToken(token);
    return true;
  } catch {
    return false;
  }
}

export { JWT_SECRET };
