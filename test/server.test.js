import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { checkServers } from '../src/server.js';
import { connectClient, fingerprint, reply, runner, sshServer } from './fixture.js';

const grace = { term: 60, kill: 60, quiet: 60 };
const texts = answer => answer.content.map(block => block.text);
const command = change => ({ description: 'Say it.', servers: ['web'], run: 'echo "$word"', args: { word: { type: 'string', description: 'A word', pattern: '.+' } }, ...change });

test.beforeEach(t => { t.mock.method(console, 'error', () => {}); });

test('each command is a tool that says what it does, where, and with what', async t => {
  const both = web => ({ web: { ...web, description: 'production' }, staging: { ...web, allowExec: true } });
  const client = await connectClient(t, runner(1, {
    servers: both,
    commands: { say: command({ readOnly: true }), deploy: command({ servers: ['web', 'staging'] }) }
  }));
  const { tools } = await client.listTools();
  const [say, deploy, exec] = ['say', 'deploy', 'ssh_exec'].map(name => tools.find(tool => tool.name === name));
  assert.equal(tools.length, 3);
  assert.match(say.description, /^Say it\.\n\nRuns on web \(production\), for at most 30 s\. Changes nothing\.\n\nCommand:\necho "\$word"$/);
  assert.deepEqual(say.inputSchema.required, ['word']);
  assert.deepEqual(Object.keys(say.inputSchema.properties), ['word']);
  assert.equal(say.annotations.readOnlyHint, true);
  assert.deepEqual(deploy.inputSchema.properties.server.enum, ['web', 'staging']);
  assert.equal(deploy.annotations.destructiveHint, true);
  // Only staging allows free commands, so there is no server to choose.
  assert.deepEqual(Object.keys(exec.inputSchema.properties), ['command']);
  assert.match(exec.description, /on staging/);
});

test('ssh_exec does not exist unless a server allows it', async t => {
  const client = await connectClient(t, runner(1, { servers: web => ({ web }), commands: { say: command() } }));
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['say']);
  assert.match(client.getInstructions(), /Only these commands are available/);
});

test('an argument stays a value, and wrong arguments never reach the server', async t => {
  const { seen, port } = await sshServer(t, ({ channel }) => reply(channel, { stdout: 'ok\n' }));
  const client = await connectClient(t, runner(port, { commands: { say: command() } }));
  const word = `a'; rm -rf / #$(id)\\`;
  const answer = await client.callTool({ name: 'say', arguments: { word } });
  assert.match(texts(answer)[0], /^Exit code 0 on web after \d+\.\d s\.$/);
  assert.equal(texts(answer)[1], 'stdout:\nok\n');
  assert.equal(answer.isError, undefined);
  assert.equal(seen.scripts[0], `word='a'\\''; rm -rf / #$(id)\\'\necho "$word"`);
  for (const wrong of [{}, { word: '-n' }, { word: 'a', other: 1 }]) {
    assert.equal((await client.callTool({ name: 'say', arguments: wrong }).catch(() => ({ isError: true }))).isError, true);
  }
  assert.equal(seen.scripts.length, 1);
});

test('a non-zero exit code is a result with both streams', async t => {
  const { port } = await sshServer(t, ({ channel }) => reply(channel, { stdout: 'half\n', stderr: 'broken p4ss\n', code: 3 }));
  const client = await connectClient(t, runner(port));
  const answer = await client.callTool({ name: 'ssh_exec', arguments: { command: 'x' } });
  assert.equal(answer.isError, undefined);
  assert.match(texts(answer)[0], /^Exit code 3 /);
  assert.deepEqual(texts(answer).slice(1), ['stdout:\nhalf\n', 'stderr:\nbroken [redacted]\n']);
});

test('output is masked where the command or its server says so', async t => {
  const { port } = await sshServer(t, ({ channel }) => reply(channel, { stdout: 'a@example.com\n' }));
  const plain = command({ run: 'x', args: {} });
  const client = await connectClient(t, runner(port, {
    servers: web => ({ web: { ...web, mask: true, allowExec: true } }),
    commands: { masked: plain, open: { ...plain, mask: false } }
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => /are masked/.test(tool.description)), [true, false, true]);
  const output = async (name, args = {}) => texts(await client.callTool({ name, arguments: args }))[1];
  assert.equal(await output('masked'), 'stdout:\n[email]\n');
  assert.equal(await output('open'), 'stdout:\na@example.com\n');
  assert.equal(await output('ssh_exec', { command: 'x' }), 'stdout:\n[email]\n');
});

test('a command at its time limit is stopped, and killed if it does not end', async t => {
  let running;
  const { seen, port } = await sshServer(t, ({ channel }) => { running = channel; channel.write('partial\n'); });
  const active = runner(port, {}, { grace });
  const run = () => active.run({ server: 'web', script: 'x', timeoutSeconds: 0.2 });
  seen.onSignal = name => { if (name === 'TERM') { running.exit('TERM'); running.end(); } };
  const stopped = await run();
  assert.deepEqual([stopped.status, stopped.ended, stopped.stdout.text], ['timeout', true, 'partial\n']);
  assert.deepEqual(seen.signals, ['TERM']);
  seen.onSignal = null;
  const stuck = await run();
  assert.deepEqual([stuck.status, stuck.ended], ['timeout', false]);
  assert.deepEqual(seen.signals, ['TERM', 'TERM', 'KILL']);
});

test('a lost connection says that the outcome is unknown, and nothing is repeated', async t => {
  const { seen, port } = await sshServer(t, ({ connection }) => connection.end());
  const client = await connectClient(t, runner(port));
  const answer = await client.callTool({ name: 'ssh_exec', arguments: { command: 'x' } });
  assert.equal(answer.isError, true);
  assert.match(texts(answer)[0], /was lost.*outcome is unknown/);
  assert.equal(seen.scripts.length, 1);
});

test('a background process that holds the output does not hold the call', async t => {
  const { port } = await sshServer(t, ({ channel }) => { channel.write('started\n'); channel.exit(0); });
  const result = await runner(port, {}, { grace }).run({ server: 'web', script: 'x', timeoutSeconds: 5 });
  assert.deepEqual([result.status, result.ended, result.exitCode, result.stdout.text], ['exited', false, 0, 'started\n']);
});

test('a noisy background process does not turn a finished command into a timeout', async t => {
  const { port } = await sshServer(t, ({ channel }) => {
    channel.exit(4);
    const noise = setInterval(() => channel.write('.'), 20);
    channel.on('close', () => clearInterval(noise));
  });
  const result = await runner(port, {}, { grace }).run({ server: 'web', script: 'x', timeoutSeconds: 0.5 });
  assert.deepEqual([result.status, result.ended, result.exitCode], ['exited', false, 4]);
});

test('a connection lost before the shell started means that nothing was run', async t => {
  const { port } = await sshServer(t, () => {}, { dropExec: true });
  await assert.rejects(runner(port).run({ server: 'web', script: 'x', timeoutSeconds: 5 }), /was not run\. The connection was lost before/);
});

test('failures before the command say that it was not run', async t => {
  const { seen, port } = await sshServer(t, () => assert.fail('nothing may run'));
  const attempt = async (change, env) => {
    const client = await connectClient(t, runner(port, { servers: web => ({ web: { ...web, allowExec: true, ...change } }) }, { env }));
    const answer = await client.callTool({ name: 'ssh_exec', arguments: { command: 'x' } });
    assert.equal(answer.isError, true);
    assert.match(texts(answer)[0], /^The command was not run\. /);
    assert.doesNotMatch(texts(answer)[0], /wr0ng/);
    return texts(answer)[0];
  };
  assert.match(await attempt({}, { PW: 'wr0ng' }), /refused the login of u/);
  assert.deepEqual(seen.attempts, ['none', 'password'], 'a refused password is sent once');
  assert.match(await attempt({}, {}), /environment variable PW is not set/);
  assert.match(await attempt({ hostKeySha256: `SHA256:${'A'.repeat(43)}` }), /not the trusted one from hostKeySha256/);
  assert.ok((await attempt({ hostKeySha256: undefined })).includes(`It presented ${fingerprint}.`));
  assert.match(await attempt({ identityFile: '/no/such/key' }), /private key file could not be read \(ENOENT\)/);
  assert.match(await attempt({ port: 9 }), /Could not connect to 127\.0\.0\.1:9 \(E[A-Z]+\)/);
});

test('an account without command execution is a refusal, not an unknown outcome', async t => {
  const { port } = await sshServer(t, () => {}, { refuseExec: true });
  await assert.rejects(runner(port).run({ server: 'web', script: 'x', timeoutSeconds: 5 }), /was not run.*does not allow this account/);
});

test('changes to one server take turns, reads do not wait', async t => {
  const open = [];
  const { seen, port } = await sshServer(t, ({ channel }) => { open.push(channel); });
  const active = runner(port);
  const run = readOnly => active.run({ server: 'web', script: 'x', timeoutSeconds: 5, readOnly });
  const calls = [run(false), run(false), run(true), run(true)];
  while (open.length < 3) await sleep(5);
  await sleep(50);
  assert.equal(seen.scripts.length, 3);
  for (const channel of open.splice(0)) reply(channel);
  while (!open.length) await sleep(5);
  reply(open[0]);
  for (const result of await Promise.all(calls)) assert.equal(result.exitCode, 0);
});

test('cancelling stops the command, and a waiting one never starts', async t => {
  let running;
  const { seen, port } = await sshServer(t, ({ channel }) => { running = channel; });
  seen.onSignal = () => { running.exit('TERM'); running.end(); };
  const active = runner(port, {}, { grace });
  const first = active.run({ server: 'web', script: 'first', timeoutSeconds: 5 });
  const second = active.run({ server: 'web', script: 'second', timeoutSeconds: 5 });
  second.catch(() => {});
  while (!running) await sleep(5);
  await active.shutdown();
  assert.deepEqual([(await first).status, (await first).ended], ['cancelled', true]);
  await assert.rejects(second, /was not run.*cancelled/);
  assert.deepEqual(seen.scripts, ['first']);
});

test('the check logs in to every server and runs nothing', async t => {
  const { seen, port } = await sshServer(t, () => {});
  const active = runner(port, { servers: web => ({ web: { ...web, allowExec: true }, other: { ...web, passwordEnv: 'NONE' } }) });
  const { ok, lines } = await checkServers(active.config, active.connectOptions);
  assert.equal(ok, false);
  assert.deepEqual(lines, [
    `web: logged in to 127.0.0.1:${port} as u.`,
    'other: The environment variable NONE is not set for this MCP server. The user has to set it and restart the MCP client.',
    'Tools: ssh_exec.'
  ]);
  assert.deepEqual(seen.scripts, []);
});

test('the program serves the example configuration over stdio, and explains a missing one', async () => {
  const entry = fileURLToPath(new URL('../src/server.js', import.meta.url));
  const env = { ...process.env, SSH_MCP_CONFIG: fileURLToPath(new URL('../config.example.json', import.meta.url)) };
  const client = new Client({ name: 'ssh-mcp-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env }));
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['service_status', 'nginx_errors', 'deploy', 'ssh_exec']);
  await client.close();
  const missing = { ...env, SSH_MCP_CONFIG: path.resolve('no-such.json') };
  const failed = await new Promise(resolve => {
    execFile(process.execPath, [entry, '--check'], { env: missing }, (error, stdout, stderr) => resolve({ code: error?.code, stdout, stderr }));
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Could not read the configuration file .*no-such\.json/);
  // The agent learns the reason too, instead of finding no tools.
  const setup = new Client({ name: 'ssh-mcp-test', version: '1.0.0' });
  await setup.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env: missing, stderr: 'ignore' }));
  const { tools } = await setup.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['ssh_setup']);
  assert.match(tools[0].description, /no-such\.json/);
  const answer = await setup.callTool({ name: 'ssh_setup', arguments: {} });
  assert.equal(answer.isError, undefined);
  assert.match(texts(answer)[0], /Configuration file: .*no-such\.json/);
  assert.match(texts(answer)[0], /"nginx_errors": \{/);
  await setup.close();
});

test('server.json matches package.json', async () => {
  const read = async file => JSON.parse(await fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8'));
  const [pkg, server] = [await read('package.json'), await read('server.json')];
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.packages[0].identifier, pkg.name);
  for (const version of [server.version, server.packages[0].version]) assert.equal(version, pkg.version);
  assert.ok(server.description.length <= 100, 'the registry limits descriptions to 100 characters');
});
