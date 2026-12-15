import { isIP } from 'net';
import { listenHost } from '../listenHost.js';

// Listening on loopback is not enough on its own: a web page can point a name it
// controls at 127.0.0.1 and, as far as the browser knows, talk to Skima from its own
// origin, so CORS and the API header no longer apply. Such a request still names
// that other host in its Host header, so only the names Skima is really reached by
// are accepted.

// As they appear in a Host header, and as a listen address.
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];
const LOOPBACK_LISTEN = ['localhost', '127.0.0.1', '::1'];

function list(value) {
  return (value || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
}

/** The host name of a Host header value, without the port, lower case. */
export function hostName(value) {
  const host = (value || '').trim().toLowerCase();
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.split(':')[0];
}

function originHost(origin) {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The host names to accept, or null to accept any.
 * The loopback names are always accepted: a rebound request carries its own name,
 * never these, and the container's entrypoint and health checks call localhost.
 * Listening on loopback (the desktop): those, plus ALLOWED_HOSTS.
 * Listening beyond it (Docker, or SKIMA_HOST): those, plus the hosts of
 * ALLOWED_ORIGINS and ALLOWED_HOSTS. With neither set, IP addresses are accepted as
 * well (see hostCheck); the public online demo (DEMO_MODE), whose data is public and
 * read-only, accepts any name.
 */
export function allowedHosts(env = process.env) {
  const extra = list(env.ALLOWED_HOSTS).map(hostName);
  const host = listenHost(env)?.toLowerCase();
  if (LOOPBACK_LISTEN.includes(host)) return [...LOOPBACK_NAMES, ...extra];
  const configured = [...list(env.ALLOWED_ORIGINS).map(originHost).filter(Boolean), ...extra];
  if (configured.length) return [...LOOPBACK_NAMES, ...configured];
  return env.DEMO_MODE === 'true' ? null : [...LOOPBACK_NAMES];
}

/** Whether a Host name is an IP address (IPv6 in brackets, as in a Host header). */
export function isAddress(name) {
  return isIP(name.replace(/^\[|\]$/g, '')) !== 0;
}

export function hostCheck(env = process.env) {
  const allowed = allowedHosts(env);
  // A self-hosted server reached by its address keeps working with nothing set: a
  // rebinding page can only use a DNS name. Names need ALLOWED_HOSTS.
  const host = listenHost(env)?.toLowerCase();
  const nothingConfigured = !list(env.ALLOWED_HOSTS).length && !list(env.ALLOWED_ORIGINS).length;
  const acceptAddresses = !LOOPBACK_LISTEN.includes(host) && nothingConfigured;
  return function checkHost(req, res, next) {
    const name = hostName(req.headers.host);
    if (!allowed || allowed.includes(name) || (acceptAddresses && isAddress(name))) return next();
    return res.status(421).json({
      message: 'Unknown host. To reach Skima by this name, add it to ALLOWED_HOSTS.',
      code: 'HOST_NOT_ALLOWED',
    });
  };
}

/**
 * A start-up line for a server reachable from outside that refuses names: whoever
 * puts it behind a proxy or a tunnel and gets 421 looks at the log first.
 * Null when there is nothing to say.
 */
export function hostNotice(env = process.env) {
  const host = listenHost(env)?.toLowerCase();
  if (LOOPBACK_LISTEN.includes(host)) return null;
  if (list(env.ALLOWED_HOSTS).length || list(env.ALLOWED_ORIGINS).length) return null;
  if (env.DEMO_MODE === 'true') return null;
  return '[Skima Server] Accepting localhost and IP addresses only. To reach Skima by a name '
    + '(a domain, a reverse proxy or a tunnel), set ALLOWED_HOSTS, for example ALLOWED_HOSTS=skima.example.com';
}
