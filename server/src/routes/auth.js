import express from 'express';
import bcrypt from 'bcryptjs';
import { issueToken, verifyToken } from '../middleware/auth.js';
import { prisma } from '../db.js';

const router = express.Router();

// Simple in-memory rate limiter for password checks: login and the current-password
// check in PUT /api/config share it, so neither can be used to guess faster.
const loginAttempts = new Map();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export function checkRateLimit(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip);

  if (!record || now - record.firstAttempt > WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAttempt: now });
    return true;
  }

  if (record.count >= MAX_ATTEMPTS) {
    return false;
  }

  record.count++;
  return true;
}

// Allow tests to reset rate limiter state
export function resetRateLimiter() {
  loginAttempts.clear();
}

/**
 * POST /api/auth/login
 * Authenticate admin user with password from SystemConfig
 */
router.post('/login', async (req, res) => {
  try {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    if (!checkRateLimit(clientIp)) {
      return res.status(429).json({
        message: 'Demasiados intentos. Intenta de nuevo en 15 minutos.',
        code: 'RATE_LIMITED'
      });
    }

    const { password } = req.body;

    // Get password from SystemConfig
    const config = await prisma.systemConfig.findFirst();

    // If no password configured, grant access with any input
    if (!config?.adminPassword) {
      const token = issueToken(config?.adminPassword);
      return res.json({
        success: true,
        token,
        message: 'Access granted (no password configured)'
      });
    }

    if (!password) {
      return res.status(400).json({
        message: 'Password required',
        code: 'PASSWORD_REQUIRED'
      });
    }

    // Compare using bcrypt if the stored password is a hash, otherwise plain compare for migration
    let isValid = false;
    let storedPassword = config.adminPassword;
    if (storedPassword.startsWith('$2a$') || storedPassword.startsWith('$2b$')) {
      isValid = await bcrypt.compare(password, storedPassword);
    } else {
      // Legacy plaintext comparison - auto-upgrade to bcrypt on successful login
      isValid = password === storedPassword;
      if (isValid) {
        storedPassword = await bcrypt.hash(password, 10);
        await prisma.systemConfig.update({
          where: { id: config.id },
          data: { adminPassword: storedPassword }
        });
      }
    }

    if (!isValid) {
      return res.status(401).json({
        message: 'Incorrect password',
        code: 'INVALID_PASSWORD'
      });
    }

    // Bound to the password as stored now (after any upgrade above)
    const token = issueToken(storedPassword);

    res.json({
      success: true,
      token,
      message: 'Login successful'
    });
  } catch (error) {
    console.error('[API] POST /api/auth/login failed:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * GET /api/auth/verify
 * Check if current token is valid
 */
router.get('/verify', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.json({ authenticated: false });
  }

  try {
    const token = authHeader.split(' ')[1];
    const decoded = await verifyToken(token);
    res.json({ authenticated: true, user: decoded });
  } catch (err) {
    console.error('[API] Token verification failed:', err.message);
    res.json({ authenticated: false });
  }
});

export default router;
