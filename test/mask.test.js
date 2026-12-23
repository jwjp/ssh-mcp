import assert from 'node:assert/strict';
import test from 'node:test';
import { mask } from '../src/mask.js';

test('personal data and secrets are masked in the forms logs have', () => {
  for (const [text, expected] of [
    ['mail kim.test+a@example.co.kr, a%40b.com', 'mail [email], [email]'],
    ['tel 010-1234-5678 / 01098765432 / +82 10-1234-5678', 'tel [phone] / [phone] / [phone]'],
    ['rrn 900101-1234567 9001011234567', 'rrn [id number] [id number]'],
    ['card 4111 1111 1111 1111 and 4111111111111111', 'card [card number] and [card number]'],
    ['{"password":"hun ter,2","access_token": "abc","id":42}', '{"password":"[masked]","access_token": "[masked]","id":42}'],
    ['{"body":"{\\"password\\":\\"hunter2\\",\\"ok\\":1}"}', '{"body":"{\\"password\\":\\"[masked]\\",\\"ok\\":1}"}'],
    ["['db_password' => 'x y']", "['db_password' => '[masked]']"],
    ['GET /a?token=s3cr3t&page=2', 'GET /a?token=[masked]&page=2'],
    ['DB_PASSWORD=s3cr3t', 'DB_PASSWORD=[masked]'],
    ['Authorization: Bearer abc123.xyz', 'Authorization: Bearer [masked]'],
    ['jwt eyJhbGciOi.eyJzdWIi.sig-1', 'jwt [masked]'],
    ['mysql://app:p4ss@db/shop', 'mysql://app:[masked]@db/shop'],
    ['x\n-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\ny', 'x\n[private key]\ny']
  ]) assert.equal(mask(text), expected);
});

test('ordinary log text stays as it is', () => {
  for (const text of [
    '2026/12/23 15:26:01 [error] 12345#12345: *678 client: 192.0.2.21, time 1766471161',
    '2026-12-23T05:57:14.118777753Z 172.20.0.1 - "GET /index.php" 404 0.004',
    '{"trace":"9f3c1a2b4d5e6f70","ms":1766471161234,"us":1766471161234567,"id":4111111111111112}',
    'nginx@sha256 up 4 days, 0.0.0.0:8087->8080/tcp',
    'token refresh failed; password must not be empty'
  ]) assert.equal(mask(text), text);
});

test('masking stays fast on a megabyte without line breaks', () => {
  for (const unit of ['a', '1', 'eyJ', 'token=', '://a:', '-----BEGIN PRIVATE KEY-----', 'password="']) {
    const started = performance.now();
    mask(unit.repeat(Math.ceil(1024 * 1024 / unit.length)));
    assert.ok(performance.now() - started < 3000, `${unit}: ${performance.now() - started} ms`);
  }
});
