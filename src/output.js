import { stripVTControlCharacters } from 'node:util';

const BEFORE_LIMIT = 64 * 1024;

// Keeps the start and the end of a stream within a byte limit. Errors and the
// newest log lines come last, so the end gets three quarters.
export class Capture {
  #head = [];
  #tail = [];
  #headBytes = 0;
  #tailBytes = 0;
  #total = 0;
  #start;
  #before = Buffer.alloc(0);

  // With `start`, everything up to that line is dropped: a greeting from the
  // account's .bashrc is not output of the command. Without the line, all of
  // it is kept, since it may say why the command did not start.
  constructor(limit, start) {
    this.#start = start && Buffer.from(`${start}\n`);
    this.headLimit = Math.floor(limit / 4);
    this.tailLimit = limit - this.headLimit;
  }

  push(chunk) {
    if (this.#start) {
      this.#before = Buffer.concat([this.#before, chunk]);
      const at = this.#before.indexOf(this.#start);
      if (at < 0 && this.#before.length < BEFORE_LIMIT) return;
      chunk = at < 0 ? this.#before : this.#before.subarray(at + this.#start.length);
      this.#start = null;
    }
    this.#total += chunk.length;
    const room = this.headLimit - this.#headBytes;
    if (room > 0) {
      const part = chunk.subarray(0, room);
      this.#head.push(part);
      this.#headBytes += part.length;
      chunk = chunk.subarray(part.length);
    }
    if (!chunk.length) return;
    this.#tail.push(chunk);
    this.#tailBytes += chunk.length;
    while (this.#tailBytes - this.#tail[0].length >= this.tailLimit) this.#tailBytes -= this.#tail.shift().length;
  }

  // The text, and how many bytes were left out of its middle.
  read() {
    if (this.#start) {
      this.#start = null;
      this.push(this.#before);
    }
    let head = Buffer.concat(this.#head);
    let tail = Buffer.concat(this.#tail);
    if (tail.length > this.tailLimit) tail = tail.subarray(tail.length - this.tailLimit);
    if (head.length + tail.length === this.#total) return { text: clean(Buffer.concat([head, tail]).toString('utf8')), omitted: 0 };
    // Cut at line ends where there are any, else between characters.
    const headEnd = head.lastIndexOf(10) + 1;
    head = head.subarray(0, headEnd || characterStart(head, head.length));
    const tailStart = tail.indexOf(10) + 1;
    if (tailStart && tailStart < tail.length) tail = tail.subarray(tailStart);
    else while (tail.length && (tail[0] & 0xc0) === 0x80) tail = tail.subarray(1);
    const omitted = this.#total - head.length - tail.length;
    const before = clean(head.toString('utf8'));
    return { text: `${before}${before && !before.endsWith('\n') ? '\n' : ''}[... ${omitted} bytes omitted ...]\n${clean(tail.toString('utf8'))}`, omitted };
  }
}

// Where the last character begins if it is cut off at `end`, else `end`.
function characterStart(buffer, end) {
  let start = end - 1;
  while (start > 0 && end - start < 4 && (buffer[start] & 0xc0) === 0x80) start--;
  const lead = buffer[start];
  const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return start + length > end ? start : end;
}

// Text as a terminal would leave it: no colors, and only the last state of a
// progress line that rewrites itself.
export function clean(text) {
  return stripVTControlCharacters(text).replace(/\r\n/gu, '\n').split('\n')
    .map(line => line.slice(line.lastIndexOf('\r', line.length - 2) + 1))
    .join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, '');
}
