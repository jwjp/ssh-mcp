// Checks the runner against a real OpenSSH server; started by start.sh.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseConfig } from '../src/config.js';
import { buildScript, checkServers, Runner } from '../src/server.js';
import { bootstrap } from '../src/ssh.js';

const base = { host: '127.0.0.1', port: 2222, allowExec: true };
const shells = ['bash', 'dash', 'fish', 'tcsh', 'zsh'];
const config = parseConfig({
  maxOutputBytes: 4096,
  servers: {
    ...Object.fromEntries(shells.map(shell => [shell, { ...base, user: `u${shell}`, passwordEnv: 'PW' }])),
    inbash: { ...base, user: 'udash', passwordEnv: 'PW', shell: 'bash' },
    key: { ...base, user: 'ubash', identityFile: '/tmp/key', passphraseEnv: 'PHRASE' },
    agent: { ...base, user: 'ubash', agent: 'auto' },
    prompt: { ...base, port: 2223, user: 'ubash', passwordEnv: 'PW' }
  }
});
const runner = new Runner(config);
const run = (server, script, timeoutSeconds = 20, signal) => runner.run({ server, script, timeoutSeconds, readOnly: true }, signal);
const processes = text => execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').filter(line => line.includes(text)).length;

const { ok, lines } = await checkServers(config);
console.log(lines.join('\n'));
assert.ok(ok);

// Whatever shell the account has, a value arrives as it is.
const value = `it's "$HOME" \`id\` $(id) \\ \\' !x * ; # 한글`;
await Promise.all(shells.map(async shell => {
  const result = await run(shell, buildScript('printf "%s" "$v"; echo; printf "%s" "$n" >&2; exit 7', { v: value, n: 5 }));
  assert.equal(result.stdout.text, `${value}\n`, shell);
  assert.equal(result.stderr.text, '5', shell);
  assert.deepEqual([result.status, result.ended, result.exitCode], ['exited', true, 7], shell);
}));
assert.equal((await run('inbash', 'a=(1 2 3); echo "${a[2]}"')).stdout.text, '3\n');
assert.match((await run('bash', 'if then')).stderr.text, /yntax error/);

// A program that asks for input gets none instead of waiting for it.
assert.equal((await run('bash', 'read answer || echo none')).stdout.text, 'none\n');

const long = await run('bash', 'seq 1 200000');
assert.match(long.stdout.text, /^1\n2\n/);
assert.match(long.stdout.text, /\n200000\n$/);
assert.ok(long.stdout.omitted > 1_000_000);

// Large output, over several connections at once, arrives without a gap.
const size = 20_000_000;
for (const big of await Promise.all(shells.map(shell => run(shell, `yes 0123456 | head -c ${size}; echo end >&2`)))) {
  const [before, after] = big.stdout.text.split(/\[\.\.\. \d+ bytes omitted \.\.\.\]\n/u);
  assert.equal(before.length + big.stdout.omitted + after.length, size);
  assert.deepEqual([big.ended, big.exitCode, big.stderr.text], [true, 0, 'end\n']);
}
// Short commands one after another, where a late or early close would show.
for (let i = 0; i < 40; i += 4) {
  const results = await Promise.all([0, 1, 2, 3].map(n => run('dash', `echo ${i + n}; exit ${i + n}`)));
  results.forEach((result, n) => assert.deepEqual([result.stdout.text, result.exitCode, result.ended], [`${i + n}\n`, i + n, true]));
}

// The time limit ends the shell and its children, also one that ignores TERM.
const [slow, stubborn, cancelled] = await Promise.all([
  run('bash', 'echo before; sleep 1111 | cat', 1),
  run('bash', 'trap "" TERM; sleep 2222; sleep 2222', 1),
  run('bash', 'sleep 3333', 20, AbortSignal.timeout(1000))
]);
assert.deepEqual([slow.status, slow.ended, slow.stdout.text], ['timeout', true, 'before\n']);
assert.deepEqual([stubborn.status, stubborn.ended, stubborn.exitSignal], ['timeout', true, 'SIGKILL']);
assert.deepEqual([cancelled.status, cancelled.ended], ['cancelled', true]);
await sleep(200);
for (const seconds of [1111, 2222, 3333]) assert.equal(processes(`sleep ${seconds}`), 0, `sleep ${seconds} is still running`);

const background = await run('bash', 'sleep 5 & echo started');
assert.deepEqual([background.status, background.ended, background.exitCode, background.stdout.text], ['exited', false, 0, 'started\n']);

// Half a script, as after a lost connection, is never run.
const { command, input } = bootstrap('sh', 'touch /tmp/half');
const half = spawnSync('sh', ['-c', command], { input: input.slice(0, -5) });
assert.equal(half.status, 97);
assert.ok(!existsSync('/tmp/half'));
assert.equal(spawnSync('sh', ['-c', command], { input }).status, 0);
assert.ok(existsSync('/tmp/half'));

// The connection dies while the command runs.
const dying = run('bash', 'sleep 1; kill -9 $(ps -o ppid= -p $PPID) $PPID; sleep 2');
assert.equal((await dying).status, 'lost');

await runner.shutdown();
console.log('verified');
