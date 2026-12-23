# Security policy

## Supported versions

Fixes are made in the newest version only. Update before reporting a problem.

## Reporting a vulnerability

Report it privately through [GitHub's security advisories](https://github.com/jwjp/ssh-mcp/security/advisories/new), not in a public issue. Describe the version, the SSH server software, and the steps that show the problem. Leave out real passwords, keys, and host names.

## Scope

Examples of what counts as a vulnerability:

- An argument of a defined command runs as shell code, although the command only uses it as `"$name"`.
- A command runs that is not in the configuration, on a server without `allowExec`.
- A connection is made to a server whose host key is not trusted.
- A configured password or passphrase, or a private key, appears in a tool result or in the log.
- A command is reported as not run although it was, or is run twice.

What an agent does with `ssh_exec` where the user allowed it is not one. The [README](README.md#what-protects-your-server-and-what-does-not) describes the known limits.
