# SSH Workspace MCP

A local stdio MCP server that lets an AI agent run **the commands you define** on your servers over SSH. Each command becomes an MCP tool of its own, with a description, typed arguments, and a time limit, so the agent sees at once what it can do and your MCP client can ask for approval per command.

Running any other command is off by default. For file transfers, use [`@jwjp/ftp-mcp`](https://github.com/jwjp/ftp-mcp).

## Requirements

- Node.js 22.12 or newer
- A server with SSH access and a POSIX shell (`sh` or `bash`). Windows servers are not supported.
- An MCP client that can start a local stdio server

## Setup

```sh
npm install -g @jwjp/ssh-mcp
```

npm may report that install scripts of `ssh2` or `cpu-features` were blocked. They only build optional native speedups, so you can leave them blocked.

The quickest way is to register the server first (step 4) and tell your agent: *Set up SSH access to my server.* Without a configuration, the server offers one tool, `ssh_setup`, which explains the format to the agent. Look at the commands it proposes before you accept them. To do it by hand:

1. Copy [`config.example.json`](config.example.json) to `~/.config/ssh-workspace-mcp/config.json`, or set `SSH_MCP_CONFIG` to another path. Keep it outside your projects: whoever can edit this file, an agent included, decides which commands exist.
2. Change the servers and commands to yours.
3. Test the logins. This runs no command:

   ```sh
   ssh-workspace-mcp --check
   ```

4. Register the server in your MCP client. In Claude Code:

   ```sh
   claude mcp add --scope user --transport stdio ssh -- ssh-workspace-mcp
   ```

   In Codex, add it to `~/.codex/config.toml`. `env_vars` passes on the variables that your configuration names:

   ```toml
   [mcp_servers.ssh]
   command = "ssh-workspace-mcp"
   env_vars = ["SSH_MCP_CONFIG", "SSH_AUTH_SOCK"]
   ```

   In VS Code with GitHub Copilot, add it to `~/.copilot/mcp-config.json`:

   ```json
   {
     "mcpServers": {
       "ssh": {
         "type": "stdio",
         "command": "ssh-workspace-mcp",
         "args": [],
         "tools": ["*"]
       }
     }
   }
   ```

To run a checkout instead, use `npm ci --ignore-scripts` there. From a checkout, or if a client on Windows cannot start the command, use `node` as the command and the absolute path of `src/server.js` as its first argument. For the global install, that file is in `@jwjp/ssh-mcp` under the folder that `npm root -g` prints.

Restart the MCP client after changing the configuration. If the file has a mistake, the only tool is `ssh_setup`, which tells the agent what is wrong.

## Commands

```json
"nginx_errors": {
  "description": "Show the newest lines of the nginx error log. Start here when a page returns a 5xx error.",
  "servers": ["web"],
  "run": "tail -n \"$lines\" /var/log/nginx/error.log",
  "args": {
    "lines": { "type": "integer", "description": "How many lines", "min": 1, "max": 500, "default": 50 }
  },
  "readOnly": true
}
```

| Field | Meaning |
| --- | --- |
| `description` | What the command does and when to use it. The agent chooses by this text |
| `servers` | Where it may run. With more than one, the agent chooses through a `server` argument |
| `run` | Shell script, as a string or a list of lines. The agent sees it, so put no secrets in it |
| `args` | Arguments, available in `run` as shell variables. Write them as `"$name"`, in double quotes |
| `readOnly` | `true` if it changes nothing. This is your statement, not something the server checks (default `false`) |
| `mask` | `true` masks personal data and secrets in the output (default: the `mask` of the server) |
| `timeoutSeconds` | Time limit, up to 3600 (default 30). The MCP client may have a shorter one of its own |

An argument is an `integer` with optional `min` (default 0) and `max`, or a `string` with either `enum` or `pattern`, a regular expression the whole value must match. Any argument may have a `default`. A string that starts with `-` or contains control characters is refused.

## Servers

| Field | Meaning |
| --- | --- |
| `host`, `port`, `user` | Where and as whom to log in. The port defaults to 22. `~/.ssh/config` is not read |
| `description` | Shown to the agent, such as `production` |
| `identityFile`, `passphraseEnv` | Private key file, and the **name** of the environment variable with its passphrase |
| `agent` | `auto` for the running SSH agent, or the path of its socket. It is never forwarded |
| `passwordEnv` | The **name** of the environment variable with the password |
| `hostKeySha256` | Trusted host key fingerprint, `SHA256:...`. Without it, the keys in `~/.ssh/known_hosts` are trusted. An unknown host is refused |
| `shell` | `sh` (default) or `bash` |
| `mask` | `true` masks personal data and secrets in the output of all commands on this server (default `false`) |
| `allowExec` | `true` adds the `ssh_exec` tool, which runs any command on this server (default `false`) |
| `execTimeoutSeconds` | Time limit of `ssh_exec` (default 30) |

The top-level `maxOutputBytes` (default 32768) limits stdout, and a quarter of it stderr. Longer output keeps its start and its end.

## What protects your server, and what does not

- **The login account is the real limit.** With `ssh_exec`, an agent can do whatever that account can. There is no list of forbidden commands, because a shell offers endless ways around one. Use an account with few rights, and leave `allowExec` off in production.
- An argument reaches the script as a value and is not run as code. That holds only while your script does not evaluate it itself. A string argument that is not in double quotes, or that goes into `eval` or `sh -c`, is refused when the server starts. This check finds common mistakes, not every one: a value passed to `ssh`, `awk`, or a script of yours may still be run there.
- Approval is up to your MCP client. Tools are marked read-only or destructive, but only the client can make the agent wait for you.
- Output goes into the conversation. The configured passwords and passphrases are always removed from it. `mask` also replaces email addresses, card numbers, Korean phone and registration numbers, tokens, private keys, and values named like a password. It recognizes forms, not meanings: names and addresses stay, so do not define commands that print what must not be seen.

## How a command runs

- Each call logs in anew and gets a new shell without a terminal or input. Nothing carries over between calls. Use `sudo -n` and other non-interactive forms.
- Commands without `readOnly` run one after another on each server, within one MCP process.
- At the time limit, when the call is cancelled, or when the session ends, the command and its children get `TERM`, then `KILL` after 5 seconds. This needs OpenSSH 7.9 or newer. If the end is not confirmed, the result says that the command may still be running. A process that moved to a session of its own is not reached.
- Text that the account's `.bashrc` prints at login is left out.
- Every result says whether the command ran: its exit code, that it was not run, or that the outcome is unknown, as after a lost connection. The server never runs a command a second time by itself.

## Development

```sh
npm test
docker build -t ssh-mcp-openssh integration
docker run --rm -v "$PWD:/repo:ro" ssh-mcp-openssh bash /repo/integration/start.sh
```

The second suite checks logins, quoting, signals, and lost connections against OpenSSH, with accounts that use bash, dash, fish, tcsh, and zsh.

`node integration/package.mjs` installs the packed tarball and starts it.

To release, bump the version in `package.json`, `package-lock.json`, and `server.json` (`version` and `packages[0].version`) through a pull request, then publish a GitHub release tagged `v<version>`. The `Publish` workflow tests that commit and publishes it to npm through trusted publishing, then to the MCP Registry.

Report a vulnerability as [SECURITY.md](SECURITY.md) says. Contributions are welcome under the MIT license.
