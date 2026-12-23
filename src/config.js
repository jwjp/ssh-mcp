import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as z from 'zod/v4';
import { UserError } from './errors.js';
import { variableUses } from './shell.js';

export const EXEC_TOOL = 'ssh_exec';
export const DEFAULT_TIMEOUT_SECONDS = 30;
export const MAX_TIMEOUT_SECONDS = 3600;
export const DEFAULT_OUTPUT_BYTES = 32 * 1024;

const seconds = z.number().int().min(1).max(MAX_TIMEOUT_SECONDS);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u, 'must be the name of an environment variable, not its value');
const noControl = z.string().min(1).regex(/^[^\x00-\x1f\x7f]+$/u, 'must not contain control characters');

const serverSchema = z.strictObject({
  description: noControl.optional(),
  host: z.string().regex(/^[^\s/@\x00-\x1f\x7f]+$/u, 'must be a hostname or IP address, without a scheme, user, or path'),
  port: z.number().int().min(1).max(65535).default(22),
  user: noControl,
  identityFile: noControl.optional(),
  passphraseEnv: envName.optional(),
  agent: noControl.optional(),
  passwordEnv: envName.optional(),
  hostKeySha256: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/u, 'must be a fingerprint as in SHA256:...').optional(),
  shell: z.enum(['sh', 'bash']).default('sh'),
  mask: z.boolean().default(false),
  allowExec: z.boolean().default(false),
  execTimeoutSeconds: seconds.default(DEFAULT_TIMEOUT_SECONDS)
}).refine(server => server.identityFile || server.agent || server.passwordEnv, 'set identityFile, agent, or passwordEnv');

const argumentSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('integer'),
    description: noControl,
    min: z.number().int().default(0),
    max: z.number().int().default(Number.MAX_SAFE_INTEGER),
    default: z.number().int().optional()
  }),
  z.strictObject({
    type: z.literal('string'),
    description: noControl,
    enum: z.array(noControl).min(1).optional(),
    pattern: z.string().min(1).optional(),
    default: z.string().optional()
  }).refine(argument => Boolean(argument.enum) !== Boolean(argument.pattern), 'set either enum or pattern, so that the accepted values are known')
]);

const commandSchema = z.strictObject({
  description: z.string().min(1),
  servers: z.array(z.string()).min(1),
  run: z.union([z.string().min(1), z.array(z.string()).min(1).transform(lines => lines.join('\n'))]),
  // Lower case keeps an argument from replacing PATH, IFS, and the like.
  args: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u, 'names use a-z, 0-9, and _'), argumentSchema).default({}),
  readOnly: z.boolean().default(false),
  mask: z.boolean().optional(),
  timeoutSeconds: seconds.default(DEFAULT_TIMEOUT_SECONDS)
});

const configSchema = z.strictObject({
  $schema: z.string().optional(),
  maxOutputBytes: z.number().int().min(1024).max(1024 * 1024).default(DEFAULT_OUTPUT_BYTES),
  servers: z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u, 'names use letters, digits, ".", "_", and "-"'), serverSchema),
  commands: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/u, 'names use a-z, 0-9, and _'), commandSchema).default({})
});

// The schema one argument gets in the tool's input. The agent sees it, so a
// wrong value is refused with the rule it broke.
export function argumentInput(argument) {
  let schema;
  if (argument.type === 'integer') schema = z.number().int().min(argument.min).max(argument.max);
  else if (argument.enum) schema = z.enum(argument.enum);
  else {
    schema = z.string().max(1000).regex(new RegExp(`^(?:${argument.pattern})$`, 'u'))
      // A value such as "-f/etc/passwd" would be read as an option.
      .refine(value => !value.startsWith('-'), 'must not start with "-"')
      .refine(value => !/[\x00-\x1f\x7f]/u.test(value), 'must not contain control characters');
  }
  if (argument.default !== undefined) schema = schema.default(argument.default);
  return schema.describe(argument.description);
}

// What is wrong with how a script uses one argument. A number, or a plain
// value from a list, stays harmless without quotes; text the agent writes
// could be split into words, and options, or be run.
function misuses(name, argument, all) {
  const uses = all.filter(use => use.name === name);
  if (!uses.length) return [`run does not use "$${name}"`];
  if (uses.every(use => use.literal)) return [`run has $${name} only in single quotes, where the shell does not replace it; write "$${name}"`];
  if (argument.type === 'integer' || argument.enum?.every(value => /^[\w./:@%+=,-]+$/u.test(value))) return [];
  if (uses.some(use => use.code)) return [`run executes "$${name}" as code, for example with eval or sh -c; pass it as a value instead, as in sh -c 'ls -- "$1"' sh "$${name}"`];
  if (uses.some(use => !use.literal && !use.quoted)) return [`write "$${name}" in double quotes everywhere in run, or its value can turn into several words and options`];
  return [];
}

function issues(error) {
  return error.issues.map(issue => `${issue.path.join('.') || 'the file'}: ${issue.issues?.[0]?.message ?? issue.message}`).join('; ');
}

export function parseConfig(value) {
  const parsed = configSchema.safeParse(value);
  if (!parsed.success) throw new UserError(`Invalid configuration. ${issues(parsed.error)}`);
  const config = parsed.data;
  const problems = [];
  for (const [name, command] of Object.entries(config.commands)) {
    const at = `commands.${name}`;
    if (name === EXEC_TOOL || name === 'ssh_setup') problems.push(`${at}: this name is reserved`);
    if (command.run.includes('\0')) problems.push(`${at}.run: must not contain a null character`);
    if (new Set(command.servers).size !== command.servers.length) problems.push(`${at}.servers: names a server twice`);
    for (const server of command.servers) {
      if (!Object.hasOwn(config.servers, server)) problems.push(`${at}.servers: there is no server named ${server}`);
    }
    const uses = variableUses(command.run);
    for (const [key, argument] of Object.entries(command.args)) {
      if (key === 'server') problems.push(`${at}.args.server: this name is reserved for the server to run on`);
      problems.push(...misuses(key, argument, uses).map(problem => `${at}.args.${key}: ${problem}`));
      if (argument.min > argument.max) problems.push(`${at}.args.${key}: min is greater than max`);
      let schema;
      try { schema = argumentInput({ ...argument, default: undefined }); }
      catch { problems.push(`${at}.args.${key}.pattern: is not a valid regular expression`); continue; }
      if (argument.default !== undefined && !schema.safeParse(argument.default).success) problems.push(`${at}.args.${key}.default: is not an accepted value`);
    }
  }
  if (!Object.keys(config.commands).length && !Object.values(config.servers).some(server => server.allowExec)) {
    problems.push('define at least one command, or set allowExec on a server');
  }
  if (problems.length) throw new UserError(`Invalid configuration. ${problems.join('; ')}`);
  return config;
}

export function configPath(env = process.env, home = os.homedir()) {
  // A client may pass an unset variable reference on as an empty string.
  const given = env.SSH_MCP_CONFIG?.trim();
  return given ? expandHome(given, home) : path.join(home, '.config', 'ssh-workspace-mcp', 'config.json');
}

export function expandHome(file, home = os.homedir()) {
  return path.resolve(/^~[\\/]/u.test(file) ? path.join(home, file.slice(2)) : file);
}

export function loadConfig(file = configPath()) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (error) { throw new UserError(`Could not read the configuration file ${file} (${error.code}). Create it, or set SSH_MCP_CONFIG to its path.`); }
  let value;
  // The parser's message quotes the file, so only the place is kept.
  try { value = JSON.parse(text.replace(/^\uFEFF/u, '')); }
  catch (error) { throw new UserError(`${file} is not valid JSON${/ \(line \d+ column \d+\)/u.exec(error.message)?.[0] ?? ''}.`); }
  return parseConfig(value);
}
