import { createHash } from 'node:crypto';
import ssh2 from 'ssh2';
import { parseConfig } from '../src/config.js';
import { createServer, Runner } from '../src/server.js';

const key = ssh2.utils.generateKeyPairSync('ed25519');
export const fingerprint = `SHA256:${createHash('sha256').update(ssh2.utils.parseKey(key.public).getPublicSSH()).digest('base64').replace(/=+$/u, '')}`;

// An SSH server in this process. It runs nothing: `onScript` gets the script
// that arrived and the channel, and plays the shell.
export async function sshServer(t, onScript, { password = 'p4ss', refuseExec = false, dropExec = false } = {}) {
  const seen = { scripts: [], connections: 0, signals: [], attempts: [] };
  const sockets = new Set();
  const server = new ssh2.Server({ hostKeys: [key.private] }, connection => {
    seen.connections++;
    sockets.add(connection);
    connection.on('error', () => {});
    connection.on('close', () => sockets.delete(connection));
    connection.on('authentication', context => {
      seen.attempts.push(context.method);
      if (context.method === 'password' && context.password === password) context.accept();
      else context.reject(['password']);
    });
    connection.on('session', accept => {
      const session = accept();
      session.on('signal', (_accept, _reject, info) => { seen.signals.push(info.name); seen.onSignal?.(info.name); });
      session.on('exec', (acceptExec, rejectExec, info) => {
        if (refuseExec) return rejectExec();
        if (dropExec) return connection.end();
        const channel = acceptExec();
        channel.on('error', () => {});
        let input = '';
        const end = /"(#end-[^"]+)"/u.exec(info.command)[1];
        channel.on('data', chunk => {
          input += chunk;
          if (!input.endsWith(`\n${end}\n`)) return;
          const script = input.slice(0, -end.length - 2);
          seen.scripts.push(script);
          onScript({ script, channel, connection, command: info.command });
        });
      });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.end(); server.close(); });
  return { seen, port: server.address().port };
}

export function reply(channel, { stdout = '', stderr = '', code = 0 } = {}) {
  if (stderr) channel.stderr.write(stderr);
  if (stdout) channel.write(stdout);
  channel.exit(code);
  channel.end();
}

export function runner(port, { servers, commands, ...rest } = {}, { grace, env = { PW: 'p4ss' } } = {}) {
  const web = { host: '127.0.0.1', port, user: 'u', passwordEnv: 'PW', hostKeySha256: fingerprint };
  const config = parseConfig({ servers: servers?.(web) ?? { web: { ...web, allowExec: true } }, commands, ...rest });
  return new Runner(config, { connectOptions: { env, home: '/nowhere' }, grace });
}

export async function connectClient(t, active) {
  const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'ssh-mcp-test', version: '1.0.0' });
  await Promise.all([createServer(active).connect(far), client.connect(near)]);
  t.after(() => client.close());
  return client;
}
