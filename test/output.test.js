import assert from 'node:assert/strict';
import test from 'node:test';
import { Capture, clean } from '../src/output.js';

function capture(limit, text, size = 7) {
  const result = new Capture(limit);
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += size) result.push(bytes.subarray(i, i + size));
  return result.read();
}

test('output within the limit is complete', () => {
  assert.deepEqual(capture(100, 'x'.repeat(100)), { text: 'x'.repeat(100), omitted: 0 });
  assert.deepEqual(capture(100, ''), { text: '', omitted: 0 });
  assert.deepEqual(capture(100, '한글 출력\n', 1), { text: '한글 출력\n', omitted: 0 });
});

test('longer output keeps whole lines from its start and its end', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}\n`);
  const { text, omitted } = capture(400, lines.join(''));
  assert.match(text, /^line 0\nline 1\n/);
  assert.match(text, /\nline 998\nline 999\n$/);
  const [before, after] = text.split(`[... ${omitted} bytes omitted ...]\n`);
  assert.equal(before.length + after.length + omitted, lines.join('').length);
  for (const line of (before + after).split('\n').slice(0, -1)) assert.match(line, /^line \d+$/);
});

test('one long line is cut between characters', () => {
  for (const limit of [100, 101, 102, 103]) {
    const { text } = capture(limit, '가'.repeat(1000));
    assert.match(text, /^가+\n\[\.\.\. \d+ bytes omitted \.\.\.\]\n가+$/);
  }
});

test('colors, progress lines, and control characters are cleaned', () => {
  assert.equal(clean('\x1b[31mred\x1b[0m\r\nok\tx\0\n'), 'red\nok\tx\n');
  assert.equal(clean('10%\r50%\r100%\ndone\r\n'), '100%\ndone\n');
  assert.equal(clean('10%\r50%\r'), '50%');
});

test('what a login prints before the command is dropped, unless the command never starts', () => {
  for (const size of [1, 5, 100]) {
    const read = text => {
      const result = new Capture(100, '#start-1');
      const bytes = Buffer.from(text);
      for (let i = 0; i < bytes.length; i += size) result.push(bytes.subarray(i, i + size));
      return result.read().text;
    };
    assert.equal(read('✔ DEV SERVER\n#start-1\nout\n#start-1\n'), 'out\n#start-1\n');
    assert.equal(read('#start-1\n'), '');
    assert.equal(read('This account is disabled.\n'), 'This account is disabled.\n');
  }
});
