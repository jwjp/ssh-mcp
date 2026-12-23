import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import ssh2 from 'ssh2';
import { expandHome } from './config.js';
import { UserError } from './errors.js';
import { hostKeyAlgorithms, readKnownHostKeys } from './known-hosts.js';
import { Capture } from './output.js';

export const CONNECT_TIMEOUT_MS = 20_000;
// How long a stopped command gets to end by itself before it is killed, how
// long the kill gets, and how long output may stay silent after the shell
// ended before the channel is taken to be held open by a background process.
const GRACE = { term: 5_000, kill: 3_000, quiet: 2_000 };

const NOT_RUN = 'The command was not run.';

function sshAgent(value, env, platform = process.platform) {
  if (value.toLowerCase() !== 'auto') return value;
  if (env.SSH_AUTH_SOCK) return env.SSH_AUTH_SOCK;
  if (platform === 'win32') return '\\\\.\\pipe\\openssh-ssh-agent';
  throw new UserError(`${NOT_RUN} agent is "auto", but SSH_AUTH_SOCK is not set for this MCP server. Pass it on in the MCP client, or set agent to the path of the socket.`);
}

function secret(name, env) {
  if (!name) return undefined;
  if (!env[name]?.trim()) throw new UserError(`${NOT_RUN} The environment variable ${name} is not set for this MCP server. The user has to set it and restart the MCP client.`);
  return env[name];
}

// The values that must never be shown, as far as they are set.
export function secrets(config, env = process.env) {
  return Object.values(config.servers).flatMap(server => [server.passwordEnv, server.passphraseEnv]).filter(Boolean).map(name => env[name]);
}

// The login methods in order. Some servers take a password only as the answer
// to a prompt. That is tried only if the server does not offer the plain
// method: otherwise it has just refused the same password, and a second
// attempt could lock the account.
export function authMethods({ password, privateKey, agent }) {
  const methods = ['none'];
  if (privateKey) methods.push('publickey');
  if (agent) methods.push('agent');
  if (password) methods.push('password', 'keyboard-interactive');
  let offered = null;
  return accepted => {
    offered ??= accepted;
    const method = methods.shift();
    if (method !== 'keyboard-interactive') return method ?? false;
    return offered?.includes(method) && !offered.includes('password') ? method : false;
  };
}

// Answers one hidden prompt with the password, once.
function passwordPrompt(password) {
  let answered = false;
  return (_name, _instructions, _language, prompts, finish) => {
    const asked = !answered && prompts.length === 1 && !prompts[0].echo;
    if (asked) answered = true;
    finish(prompts.map(() => asked ? password : ''));
  };
}

function accessError(error, server, { presented, trusted, agentError }) {
  const where = `${server.host}:${server.port}`;
  const fail = text => new UserError(`${NOT_RUN} ${text}`, { cause: error });
  if (String(error?.message).includes('Host denied')) {
    if (trusted.length) {
      return fail(`The host key of ${where} is not the trusted one from ${server.hostKeySha256 ? 'hostKeySha256' : '~/.ssh/known_hosts'}. The connection may be intercepted. Do not work around this: the user has to confirm the server's fingerprint first.`);
    }
    return fail(`No trusted host key is known for ${where}. It presented SHA256:${presented}. The user has to compare that with a trusted source, then set hostKeySha256 or connect once with ssh.`);
  }
  if (agentError) return fail('The SSH agent did not answer. The user has to check that it is running.');
  if (error?.level === 'client-authentication') return fail(`${where} refused the login of ${server.user}. The user has to check the key, agent, or password.`);
  if (error?.level === 'client-timeout') return fail(`${where} did not answer in time.`);
  const code = /^[A-Z][A-Z0-9_]{1,31}$/u.test(error?.code ?? '') ? ` (${error.code})` : '';
  return fail(`Could not connect to ${where}${code}.`);
}

// Logs in to a server from the configuration. Credentials and known_hosts are
// read here, so that a mistake in them is told to the agent, and can be
// corrected, without affecting the other servers.
export async function connect(server, { signal, env = process.env, home = os.homedir() } = {}) {
  const options = { host: server.host, port: server.port, username: server.user, readyTimeout: CONNECT_TIMEOUT_MS, keepaliveInterval: 10_000, keepaliveCountMax: 3 };
  const known = server.hostKeySha256 ? [] : readKnownHostKeys(home, server.host, server.port);
  const trusted = server.hostKeySha256 ? [server.hostKeySha256.replace(/^SHA256:|=$/gu, '')] : known.map(key => key.sha256);
  const seen = { trusted };
  options.hostVerifier = key => {
    seen.presented = createHash('sha256').update(key).digest('base64').replace(/=+$/u, '');
    return trusted.includes(seen.presented);
  };
  // Ask for the key types on file, or the server could present another one.
  const serverHostKey = hostKeyAlgorithms(known);
  if (serverHostKey) options.algorithms = { serverHostKey };
  options.password = secret(server.passwordEnv, env);
  if (server.identityFile) {
    try { options.privateKey = await fs.readFile(expandHome(server.identityFile, home)); }
    catch (error) { throw new UserError(`${NOT_RUN} The private key file could not be read (${error.code}). The user has to check identityFile.`); }
    options.passphrase = secret(server.passphraseEnv, env);
    const parsed = ssh2.utils.parseKey(options.privateKey, options.passphrase);
    if (parsed instanceof Error) throw new UserError(`${NOT_RUN} The private key could not be used. The user has to check identityFile, and passphraseEnv if the key is encrypted.`, { cause: parsed });
  }
  if (server.agent) options.agent = sshAgent(server.agent, env);
  options.authHandler = authMethods(options);
  const client = new ssh2.Client();
  if (options.password) {
    options.tryKeyboard = true;
    client.on('keyboard-interactive', passwordPrompt(options.password));
  }
  if (signal?.aborted) throw new UserError(`${NOT_RUN} The call was cancelled.`);
  let onAbort;
  try {
    await new Promise((resolve, reject) => {
      onAbort = () => reject(new UserError(`${NOT_RUN} The call was cancelled.`));
      signal?.addEventListener('abort', onAbort, { once: true });
      // This listener stays: an error event nobody hears ends the process.
      client.on('error', error => {
        // The other login methods are still tried after this one.
        if (error?.level === 'agent') seen.agentError = error;
        else reject(error);
      });
      client.once('close', () => reject(Object.assign(new Error('closed'), { code: 'ECONNRESET' })));
      client.once('ready', resolve);
      client.connect(options);
    });
  } catch (error) {
    client.destroy();
    throw error instanceof UserError ? error : accessError(error, server, seen);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  client.setNoDelay(true);
  return client;
}

export function disconnect(client) {
  client.end();
  // A server that does not answer must not keep this process alive.
  const timer = setTimeout(() => client.destroy(), 1_000);
  client.once('close', () => clearTimeout(timer));
}

// The script goes through stdin. The command line then is a fixed text that
// every login shell reads the same way, whatever the script or an argument
// contains, and other accounts on the server do not see it in ps. A lost
// connection could cut the script short, and half a command can do harm, so
// it runs only if its last line arrived. That line also ends the reading:
// ssh2 drops a signal without a word once stdin is closed, so stdin stays
// open while the command runs, and the command reads from /dev/null.
export function bootstrap(shell, script) {
  const id = randomUUID();
  const end = `#end-${id}`;
  const start = `#start-${id}`;
  return {
    command: `exec ${shell} -c '_nl=$(printf "\\012x"); _nl=\${_nl%x}; _script=; while IFS= read -r _line; do if [ "$_line" = "${end}" ]; then exec </dev/null; echo "${start}"; echo "${start}" >&2; eval "$_script"; exit; fi; _script="$_script$_line$_nl"; done; exit 97'`,
    input: `${script}\n${end}\n`,
    start
  };
}

// Runs one script. Resolves with status:
//   exited     the shell ended; see exitCode or exitSignal
//   timeout    stopped at the time limit
//   cancelled  stopped because the client cancelled the call
//   lost       the connection was lost, so the outcome is unknown
// `ended` is false if something may still be running on the server. It is
// never run a second time: only the caller knows whether that is safe.
export function execute(client, { script, shell, timeoutMs, maxOutputBytes, signal, grace = GRACE }) {
  const { command, input, start } = bootstrap(shell, script);
  const stdout = new Capture(maxOutputBytes, start);
  const stderr = new Capture(Math.ceil(maxOutputBytes / 4), start);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let channel;
    let status = 'exited';
    let exit = null;
    let done = false;
    let timer;
    let quiet;
    const cleanUp = () => {
      done = true;
      clearTimeout(timer);
      clearTimeout(quiet);
      signal?.removeEventListener('abort', cancel);
      client.off('close', lost);
    };
    const finish = ended => {
      if (done) return;
      cleanUp();
      resolve({ status, ended, exitCode: exit?.code ?? null, exitSignal: exit?.signal ?? null, durationMs: Date.now() - started, stdout: stdout.read(), stderr: stderr.read() });
    };
    const lost = () => {
      // Once the exit code is here, only the rest of the output is missing.
      if (exit) return finish(false);
      status = 'lost';
      if (channel) return finish(false);
      notRun('The connection was lost before the command was sent.');
    };
    // The script is sent once the channel is open, so before that nothing of
    // it can have run.
    const notRun = (text, cause) => {
      if (done) return;
      cleanUp();
      reject(new UserError(`${NOT_RUN} ${text}`, { cause }));
    };
    const stop = reason => {
      if (done || status !== 'exited') return;
      // Only a background process is left, which a signal does not reach.
      if (exit) return finish(false);
      if (!channel) return notRun(reason === 'timeout' ? 'The server did not start a shell within the time limit.' : 'The call was cancelled.');
      status = reason;
      clearTimeout(timer);
      // OpenSSH passes a signal on to all processes of the command.
      channel.signal('TERM');
      timer = setTimeout(() => {
        channel.signal('KILL');
        timer = setTimeout(() => finish(false), grace.kill);
      }, grace.term);
    };
    const cancel = () => stop('cancelled');
    const waitQuiet = () => {
      if (!exit || done) return;
      clearTimeout(quiet);
      quiet = setTimeout(() => finish(false), grace.quiet);
    };
    client.once('close', lost);
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => stop('timeout'), timeoutMs);
    if (signal?.aborted) return cancel();
    client.exec(command, (error, opened) => {
      if (done) return;
      if (error) {
        const refused = error.reason !== undefined || /^Unable to exec/u.test(error.message);
        return notRun(refused ? 'The server does not allow this account to run commands.' : 'The connection was lost before the command was sent.', error);
      }
      channel = opened;
      channel.on('data', chunk => { stdout.push(chunk); waitQuiet(); });
      channel.stderr.on('data', chunk => { stderr.push(chunk); waitQuiet(); });
      channel.on('error', () => {});
      channel.on('exit', (code, name) => {
        exit = { code, signal: name ?? null };
        channel.end();
        waitQuiet();
      });
      channel.on('close', () => { if (exit) finish(true); else lost(); });
      channel.write(input);
    });
  });
}
