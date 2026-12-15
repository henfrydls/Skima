import { routePath } from './apiHeader.js';

// The import route parses its own (larger) body after sign-in; the global parser
// skips it. Compared the way Express matches routes: /api/IMPORT and /api/import/
// reach the same handler.
export function isImportPath(path) {
  return routePath(path) === '/api/import';
}

// body-parser marks its errors with a type and a 4xx status; anything else is a 500.
const KNOWN = {
  'entity.too.large': { status: 413, message: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' },
};

// Final error handler: a short JSON answer, the details only in the server log.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) {
    console.error(`[API] ${req.method} ${req.path} failed:`, err);
    return res.status(500).json({ message: 'Server error', code: 'SERVER_ERROR' });
  }
  const known = KNOWN[err.type];
  if (known) return res.status(known.status).json({ message: known.message, code: known.code });
  return res.status(status).json({ message: 'Invalid request body', code: 'BAD_REQUEST' });
}
