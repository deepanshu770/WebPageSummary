import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../src/errors.js';
import {
  validateUrlSyntax,
  isBlockedIp,
  createSsrfSafeLookup,
} from '../src/validateUrl.js';

test('validateUrlSyntax accepts valid http and https URLs', () => {
  const httpsUrl = validateUrlSyntax('https://en.wikipedia.org/wiki/Node.js');
  assert.equal(httpsUrl.hostname, 'en.wikipedia.org');

  const httpUrl = validateUrlSyntax('  http://example.com/article?id=1  ');
  assert.equal(httpUrl.protocol, 'http:');
});

test('validateUrlSyntax rejects missing, malformed, or non-http(s) URLs with INVALID_URL', () => {
  for (const bad of ['', '   ', null, undefined, 'not-a-url', 'ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)']) {
    assert.throws(
      () => validateUrlSyntax(bad),
      (err) => err instanceof AppError && err.code === 'INVALID_URL' && err.status === 400
    );
  }
});

test('validateUrlSyntax blocks localhost and private/reserved/metadata IP literals with BLOCKED_URL', () => {
  const blockedUrls = [
    'http://localhost:3000',
    'http://sub.localhost/test',
    'http://127.0.0.1:8080',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://172.16.5.4/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://[::1]:3000/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://2130706433/', // 127.0.0.1 decimal normalized by URL parser
  ];

  for (const url of blockedUrls) {
    assert.throws(
      () => validateUrlSyntax(url),
      (err) => err instanceof AppError && err.code === 'BLOCKED_URL' && err.status === 403,
      `Expected BLOCKED_URL for ${url}`
    );
  }
});

test('isBlockedIp allows public IPv4/IPv6 unicast and blocks non-unicast ranges', () => {
  assert.equal(isBlockedIp('93.184.216.34'), false);
  assert.equal(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.255.255', '192.168.0.1', '169.254.169.254', '224.0.0.1', '::1', '::', 'fe80::1', 'fe80::1%eth0', '::ffff:10.0.0.1']) {
    assert.equal(isBlockedIp(ip), true, `Expected ${ip} to be blocked`);
  }
});

test('createSsrfSafeLookup pins resolved public IPs and rejects if any resolved IP is private', async () => {
  const safeLookup = createSsrfSafeLookup(async () => [
    { address: '93.184.216.34', family: 4 },
  ]);

  await new Promise((resolve, reject) => {
    safeLookup('example.com', { all: true }, (err, records) => {
      try {
        assert.ifError(err);
        assert.deepEqual(records, [{ address: '93.184.216.34', family: 4 }]);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  // Rebinding / multi-record attack where second record is private/metadata
  const evilLookup = createSsrfSafeLookup(async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ]);

  await new Promise((resolve) => {
    evilLookup('evil.example.com', { all: false }, (err) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, 'BLOCKED_URL');
      assert.equal(err.status, 403);
      resolve();
    });
  });
});

test('createSsrfSafeLookup maps DNS failures to FETCH_FAILED', async () => {
  const failingLookup = createSsrfSafeLookup(async () => {
    throw new Error('ENOTFOUND');
  });

  await new Promise((resolve) => {
    failingLookup('nonexistent.invalid', {}, (err) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, 'FETCH_FAILED');
      assert.equal(err.status, 502);
      resolve();
    });
  });
});
