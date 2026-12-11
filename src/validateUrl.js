import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { AppError } from './errors.js';

/**
 * Normalizes a URL hostname by stripping IPv6 brackets, trailing dots, and casing.
 * @param {string} hostname
 * @returns {string}
 */
export function normalizeHostname(hostname) {
  let clean = hostname.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  return clean.replace(/\.+$/, '');
}

/**
 * Checks whether a normalized hostname refers to localhost.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLocalhostName(hostname) {
  const clean = normalizeHostname(hostname);
  return clean === 'localhost' || clean.endsWith('.localhost');
}

/**
 * Returns true if the given IP string is invalid, private, loopback, link-local,
 * unique-local, multicast, unspecified, or otherwise non-public-unicast.
 * @param {string} ip
 * @returns {boolean}
 */
export function isBlockedIp(ip) {
  if (typeof ip !== 'string' || !ip || ip.includes('%')) {
    return true;
  }

  if (!ipaddr.isValid(ip)) {
    return true;
  }

  let addr = ipaddr.parse(ip);
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) {
    addr = addr.toIPv4Address();
  }

  return addr.range() !== 'unicast';
}

/**
 * Validates URL syntax, enforces http/https protocol, and blocks localhost or blocked IP literals.
 * @param {unknown} rawUrl
 * @returns {URL}
 */
export function validateUrlSyntax(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new AppError('INVALID_URL', 'Please provide a valid webpage URL.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError('INVALID_URL', 'The provided URL is malformed.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('INVALID_URL', 'Only http and https URLs are supported.');
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    throw new AppError('INVALID_URL', 'The provided URL must include a valid host.');
  }

  if (isLocalhostName(hostname)) {
    throw new AppError('BLOCKED_URL', 'Access to localhost addresses is not allowed.');
  }

  if (ipaddr.isValid(hostname) && isBlockedIp(hostname)) {
    throw new AppError('BLOCKED_URL', 'Access to private or reserved IP addresses is not allowed.');
  }

  return parsed;
}

/**
 * Builds an SSRF-safe lookup function compatible with Node net.connect and undici Agent.
 * Resolves all records, rejects if any resolved IP is blocked, and pins to verified IP(s).
 * @param {(hostname: string, options: object) => Promise<Array<{address: string, family: number}>>} [dnsLookup]
 * @returns {(hostname: string, options: any, callback?: Function) => void}
 */
export function createSsrfSafeLookup(dnsLookup = dns.lookup) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'function' ? {} : options || {};
    const cb = typeof options === 'function' ? options : callback;

    resolveAndValidateHost(hostname, opts, dnsLookup)
      .then((records) => {
        if (opts.all) {
          cb(null, records);
          return;
        }
        cb(null, records[0].address, records[0].family);
      })
      .catch((err) => {
        cb(err);
      });
  };
}

async function resolveAndValidateHost(hostname, opts, dnsLookup) {
  const cleanHost = normalizeHostname(hostname);

  if (!cleanHost || isLocalhostName(cleanHost)) {
    throw new AppError('BLOCKED_URL', 'Access to localhost addresses is not allowed.');
  }

  if (ipaddr.isValid(cleanHost)) {
    if (isBlockedIp(cleanHost)) {
      throw new AppError('BLOCKED_URL', 'Access to private or reserved IP addresses is not allowed.');
    }
    const family = ipaddr.parse(cleanHost).kind() === 'ipv6' ? 6 : 4;
    return [{ address: cleanHost, family }];
  }

  let resolved;
  try {
    resolved = await dnsLookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw new AppError('FETCH_FAILED', `Could not resolve host "${cleanHost}".`);
  }

  const records = Array.isArray(resolved) ? resolved : [resolved];
  if (records.length === 0) {
    throw new AppError('FETCH_FAILED', `No DNS records found for "${cleanHost}".`);
  }

  const verified = records.map((record) => {
    const address = record?.address;
    if (!address || isBlockedIp(address)) {
      throw new AppError('BLOCKED_URL', 'Target host resolved to a blocked IP address.');
    }
    const family = ipaddr.parse(address).kind() === 'ipv6' ? 6 : 4;
    return { address, family };
  });

  if (opts.family === 4 || opts.family === 6) {
    const matching = verified.filter((r) => r.family === opts.family);
    if (matching.length > 0) {
      return matching;
    }
  }

  return verified;
}
