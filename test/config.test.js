import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { argumentInput, configPath, loadConfig, parseConfig } from '../src/config.js';

const server = { host: 'example.com', user: 'u', agent: 'auto' };
const command = { description: 'd', servers: ['web'], run: 'true' };
const parse = (change = {}, serverChange = {}) => parseConfig({ servers: { web: { ...server, ...serverChange } }, commands: { go: { ...command, ...change } } });

test('the example configuration is valid', () => {
  const config = loadConfig(new URL('../config.example.json', import.meta.url));
  assert.equal(config.servers.web.port, 22);
  assert.equal(config.servers.web.allowExec, false);
  assert.match(config.commands.deploy.run, /^set -e\ncd /);
  assert.equal(config.commands.deploy.readOnly, false);
});

test('mistakes are named with their place', () => {
  for (const [change, serverChange, message] of [
    [{ servers: ['db'] }, {}, /commands\.go\.servers: there is no server named db/],
    [{ readonly: true }, {}, /commands\.go: .*readonly/],
    [{}, { password: 'x' }, /servers\.web: .*password/],
    [{}, { agent: undefined }, /set identityFile, agent, or passwordEnv/],
    [{}, { host: 'ssh://example.com' }, /servers\.web\.host/],
    [{ run: 'echo $n', args: { n: { type: 'integer', description: 'd', max: -1 } } }, {}, /args\.n: min is greater than max/],
    [{ args: { n: { type: 'integer', description: 'd' } } }, {}, /args\.n: run does not use "\$n"/],
    [{ run: 'echo "$name"', args: { n: { type: 'integer', description: 'd' } } }, {}, /run does not use "\$n"/],
    [{ run: 'echo "$PATH"', args: { PATH: { type: 'integer', description: 'd' } } }, {}, /names use a-z/],
    [{ run: 'echo "$server"', args: { server: { type: 'integer', description: 'd' } } }, {}, /reserved/],
    [{ run: 'echo "$s"', args: { s: { type: 'string', description: 'd' } } }, {}, /set either enum or pattern/],
    [{ run: 'echo "$s"', args: { s: { type: 'string', description: 'd', pattern: '(' } } }, {}, /not a valid regular expression/],
    [{ run: 'echo "$s"', args: { s: { type: 'string', description: 'd', pattern: 'a+', default: 'b' } } }, {}, /default: is not an accepted value/]
  ]) assert.throws(() => parse(change, serverChange), message);
  assert.throws(() => parseConfig({ servers: { web: server }, commands: { ssh_exec: command } }), /reserved/);
  assert.throws(() => parseConfig({ servers: { web: server } }), /define at least one command, or set allowExec/);
  assert.ok(parseConfig({ servers: { web: { ...server, allowExec: true } } }));
});

test('string arguments match in full and cannot pass as options', () => {
  const accepts = (argument, value) => argumentInput({ type: 'string', description: 'd', ...argument }).safeParse(value).success;
  assert.ok(accepts({ pattern: 'v\\d+|main' }, 'v12'));
  assert.ok(!accepts({ pattern: 'v\\d+|main' }, 'v12; id'));
  assert.ok(!accepts({ pattern: 'v\\d+|main' }, 'xmain'));
  assert.ok(!accepts({ pattern: '.*' }, '-f/etc/passwd'));
  assert.ok(!accepts({ pattern: '[^x]*' }, 'a\nb'));
});

test('the configuration file is found, and errors do not quote it', async t => {
  const home = path.resolve('/home/u');
  assert.equal(configPath({}, home), path.join(home, '.config', 'ssh-workspace-mcp', 'config.json'));
  assert.equal(configPath({ SSH_MCP_CONFIG: ' ' }, home), configPath({}, home));
  assert.equal(configPath({ SSH_MCP_CONFIG: '~/a.json' }, home), path.join(home, 'a.json'));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ssh-mcp-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.throws(() => loadConfig(path.join(directory, 'none.json')), /ENOENT.*SSH_MCP_CONFIG/);
  const file = path.join(directory, 'config.json');
  await fs.writeFile(file, '{ "password": hunter2 }');
  assert.throws(() => loadConfig(file), error => /is not valid JSON/.test(error.message) && !/hunter2/.test(error.message));
});
