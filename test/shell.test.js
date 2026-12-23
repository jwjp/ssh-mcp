import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConfig } from '../src/config.js';
import { variableUses } from '../src/shell.js';

const kind = script => variableUses(script).filter(use => use.name === 'v').map(use => use.literal ? 'literal' : use.code ? 'code' : use.quoted ? 'quoted' : 'bare');

test('uses of a variable are told apart', () => {
  for (const [script, expected] of [
    ['grep "$v" f', ['quoted']],
    ['grep "${v}" f; echo "a $v b"', ['quoted', 'quoted']],
    ['grep $v f', ['bare']],
    ['grep "a"$v"b" f', ['bare']],
    ["grep '$v' f", ['literal']],
    ["echo it\\'s \"$v\"", ['quoted']],
    ['echo "it\'s $v"', ['quoted']],
    ['# don\'t\necho "$v"', ['quoted']],
    ['echo a#\'b\' "$v"', ['quoted']],
    ['x=$(grep "$v" f)', ['quoted']],
    ['x="$(grep $v f)"', ['bare']],
    ['echo "$(echo "$(echo "$v")")" "$v"', ['quoted', 'quoted']],
    ["awk -v a=\"$v\" '{ print $v }' f", ['quoted', 'literal']],
    ['cat <<EOF\nit\'s $v\nEOF\necho $v', ['quoted', 'bare']],
    ["cat <<'EOF'\n$v\nEOF\necho \"$v\"", ['literal', 'quoted']],
    ['echo \\$v "$vv"', []]
  ]) assert.deepEqual(kind(script), expected, script);
});

test('a value that is run as code is found, one passed to code is not', () => {
  for (const script of [
    'eval "$v"', 'if true; then eval "ls $v"; fi', 'sh -c "$v"', 'sudo -n bash -lc "cd /x && ls $v"',
    'docker exec app sh -c "ls $v"', '/bin/sh -e -c "$v"', 'python3 -c "print($v)"', "sh -c 'ls '\"$v\"", 'echo "$(sh -c "$v")"'
  ]) assert.deepEqual(kind(script), ['code'], script);
  for (const script of [
    `sh -c 'ls -- "$1"' sh "$v"`, 'sh "$v"', 'sh -c "ls"; echo "$v"', 'echo eval "$v"', 'git -c a=b log "$v"', 'docker exec app cat "$v"'
  ]) assert.deepEqual(kind(script), ['quoted'], script);
});

test('the configuration refuses these mistakes where the agent chooses the text', () => {
  const parse = (run, argument) => parseConfig({
    servers: { web: { host: 'h', user: 'u', agent: 'auto' } },
    commands: { go: { description: 'd', servers: ['web'], run, args: { v: { description: 'd', ...argument } } } }
  });
  const free = { type: 'string', pattern: '.+' };
  assert.throws(() => parse('grep $v f', free), /args\.v: write "\$v" in double quotes/);
  assert.throws(() => parse("grep '$v' f", free), /args\.v: run has \$v only in single quotes/);
  assert.throws(() => parse('sh -c "ls $v"', free), /args\.v: run executes "\$v" as code/);
  assert.ok(parse('grep "$v" f', free));
  // A number and a listed value cannot turn into anything else.
  assert.ok(parse('tail -n $v f', { type: 'integer' }));
  assert.ok(parse('systemctl status $v', { type: 'string', enum: ['nginx', 'php-fpm'] }));
  assert.throws(() => parse('echo $v', { type: 'string', enum: ['a b', '*'] }), /double quotes/);
});
