import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import { hostKeyAlgorithms, knownHostKeys } from '../src/known-hosts.js';

// A known_hosts line holds a key as base64; any bytes stand in for one here.
const blob = name => Buffer.from(`host key ${name}`).toString('base64');
const fingerprint = name => createHash('sha256').update(Buffer.from(`host key ${name}`)).digest('base64').replace(/=+$/u, '');
function hashed(name) {
  const salt = Buffer.from('twenty bytes of salt!');
  return `|1|${salt.toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}`;
}

test('known_hosts keys are found by name, port, pattern, and hashed name', () => {
  const text = [
    '# a comment',
    '',
    `example.com,192.0.2.7 ssh-ed25519 ${blob('plain')} user@laptop`,
    `example.com ssh-rsa ${blob('rsa')}`,
    `other.example.com ssh-ed25519 ${blob('other')}`,
    `[example.com]:2222 ssh-ed25519 ${blob('port')}`,
    `${hashed('hidden.example.com')} ecdsa-sha2-nistp256 ${blob('hashed')}`,
    `${hashed('[hidden.example.com]:2222')} ssh-ed25519 ${blob('hashed port')}`,
    `*.internal.example,!secret.internal.example ssh-ed25519 ${blob('wildcard')}`,
    'broken line'
  ].join('\r\n');
  const keys = (host, port) => knownHostKeys(text, host, port);
  assert.deepEqual(keys('example.com'), [{ type: 'ssh-ed25519', sha256: fingerprint('plain') }, { type: 'ssh-rsa', sha256: fingerprint('rsa') }]);
  assert.deepEqual(keys('192.0.2.7'), [{ type: 'ssh-ed25519', sha256: fingerprint('plain') }]);
  assert.deepEqual(keys('EXAMPLE.com'), keys('example.com'));
  // Another port is another entry, and a name is not a prefix match.
  assert.deepEqual(keys('example.com', 2222), [{ type: 'ssh-ed25519', sha256: fingerprint('port') }]);
  assert.deepEqual(keys('example.com', 2200), []);
  assert.deepEqual(keys('ample.com'), []);
  assert.deepEqual(keys('hidden.example.com'), [{ type: 'ecdsa-sha2-nistp256', sha256: fingerprint('hashed') }]);
  assert.deepEqual(keys('Hidden.Example.com'), keys('hidden.example.com'));
  assert.deepEqual(keys('hidden.example.com', 2222), [{ type: 'ssh-ed25519', sha256: fingerprint('hashed port') }]);
  assert.deepEqual(keys('db.internal.example'), [{ type: 'ssh-ed25519', sha256: fingerprint('wildcard') }]);
  assert.deepEqual(keys('secret.internal.example'), []);
});

test('known_hosts markers revoke a key and never add one', () => {
  const text = [
    `example.com ssh-ed25519 ${blob('good')}`,
    `example.com ssh-rsa ${blob('stolen')}`,
    `@revoked * ssh-rsa ${blob('stolen')}`,
    // A certificate authority's key is not the server's own key.
    `@cert-authority *.example.com ssh-ed25519 ${blob('authority')}`
  ].join('\n');
  assert.deepEqual(knownHostKeys(text, 'example.com'), [{ type: 'ssh-ed25519', sha256: fingerprint('good') }]);
  assert.deepEqual(knownHostKeys(text, 'www.example.com'), []);
});

test('host key algorithms follow the key types on file', () => {
  assert.deepEqual(hostKeyAlgorithms([{ type: 'ssh-ed25519' }, { type: 'ssh-rsa' }, { type: 'ssh-ed25519' }]), ['ssh-ed25519', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']);
});
