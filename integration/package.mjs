// Packs the package, installs the tarball in an empty directory, and starts
// the installed command, so that a file missing from the package shows up
// before a release. Usage: node integration/package.mjs [directory for the tarball]
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-mcp-package-'));
const out = path.resolve(process.argv[2] ?? work);
try {
  fs.mkdirSync(out, { recursive: true });
  const [{ filename }] = Object.values(JSON.parse(execSync(`npm pack --json --pack-destination "${out}"`, { cwd: root, encoding: 'utf8' })));
  const install = path.join(work, 'install');
  fs.mkdirSync(install);
  fs.writeFileSync(path.join(install, 'package.json'), '{}');
  execSync(`npm install --ignore-scripts --no-audit --no-fund "${path.join(out, filename)}"`, { cwd: install, stdio: 'inherit' });
  const command = path.join(install, 'node_modules', '.bin', `ssh-workspace-mcp${process.platform === 'win32' ? '.cmd' : ''}`);
  const example = path.join(install, 'node_modules', '@jwjp', 'ssh-mcp', 'config.example.json');
  const client = new Client({ name: 'ssh-mcp-package', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command, args: [], env: { ...process.env, SSH_MCP_CONFIG: example } }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['service_status', 'nginx_errors', 'deploy', 'ssh_exec']);
  await client.close();
  console.log(`verified ${filename}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
