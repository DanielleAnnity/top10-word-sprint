'use strict';
// Top-10 word frequency for make.fun's "Fastest Top-10 Word Frequency Sprint in Node".
// main.ts loads this file. It reads the one file in /input (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>.out: the ten most frequent words, count descending, then byte order ascending.
//
// How it counts:
// - The input is scanned four bytes at a time through a DataView. Every letter a-z has bit 0x40
//   set and no whitespace byte (space, tab, LF, CR) does, so ~x & 0x40404040 marks the
//   whitespace in a 4-byte chunk and its lowest set bit gives where the word ends.
// - A word of up to 12 letters is its own key: its 1 to 3 little-endian chunks, with the bytes
//   past the word masked to zero (letters are never zero, so the key also fixes the length).
//   Equal keys mean equal words; no byte comparison is needed.
// - A word of 13 letters or more is keyed by a hash of all its chunks and its length, and keeps
//   ~offset = -(offset + 1) of its first occurrence where a short word keeps its third chunk (a
//   real chunk is never negative). Every hash match is confirmed chunk by chunk against that
//   first occurrence, so different words are never merged.
// - Keys live in an open-addressing table of 4 int32s a slot: key0, key1, key2, count.
//
// How it stays fast in a short process: Node runs this once per test, so V8's optimizing
// compiler (TurboFan) works while the test runs and its compile time counts as much as the
// counting. So:
// - The hot loop is one small function, solve(). A warm-up over a small built-in text first
//   takes every path through it (each word length, long words, ties, table growth), then solve()
//   is compiled once, at once, with that complete feedback: code compiled before a path ever ran
//   would treat it as unreachable and be thrown away when the path is first taken.
// - Rare paths (long words, table growth, ranking ties) live in their own functions, kept out
//   of solve()'s compile, and each is compiled only once a test calls it often.
// This uses V8's %OptimizeFunctionOnNextCall, enabled at run time by the setFlagsFromString of
// Node's built-in v8 binding. If that is unavailable the program still runs the same way, only
// with V8's usual tiering.

const fs = require('fs');

// Optimize `f` on its next call (or do nothing when V8's natives syntax is unavailable).
let optimizeNext = function (f) {};
try {
  process.noDeprecation = true; // process.binding('v8') is the light way to reach setFlagsFromString
  const setFlags = process.binding('v8').setFlagsFromString;
  setFlags('--allow-natives-syntax');
  // Calls out of solve() stay calls: rare paths are not compiled into it.
  setFlags('--no-turbo-inlining');
  setFlags('--no-turbo-loop-peeling');
  const prepare = new Function('f', '%PrepareFunctionForOptimization(f)');
  optimizeNext = new Function('f', '%OptimizeFunctionOnNextCall(f)');
  prepare(solve);
} catch (e) {}

const PAD = 16; // bytes after the text: a space, a letter that stops the whitespace skip, room for 4-byte reads

let warm = true; // still warming up: compile nothing yet
let longHash = 0; // longWord's second result
// Work after the warm-up; a rare path is compiled once a test does this much of it.
let longChunks = 0; // 4-byte chunks of long words past their first 12 letters
let growCalls = 0;
let tieCalls = 0;

// A word of 13 letters or more starting at s (its first 12 letters already known to be
// letters): sets longHash to a hash of all its chunks and returns the offset just past it.
function longWord(dv, s, k0, k1, k2) {
  let h = Math.imul(k0, 0x9e3779b1) ^ Math.imul(k1, 0x85ebca77) ^ k2;
  let i = s + 12;
  for (;;) {
    const x = dv.getInt32(i, true);
    const t = ~x & 0x40404040;
    if (t !== 0) {
      const e = (31 - Math.clz32(t & -t)) >> 3; // first whitespace byte
      h = Math.imul(h ^ (x & ~(-1 << (e << 3))), 0x01000193);
      longHash = h ^ (h >>> 13);
      if (!warm && longChunks < 1024 && (longChunks += (i - s - 12) >> 2) >= 1024) {
        optimizeNext(longWord);
        optimizeNext(sameWord);
      }
      return i + e;
    }
    h = Math.imul(h ^ x, 0x01000193);
    i += 4;
  }
}

// Whether the len-byte words at offsets p and q are equal, compared four bytes at a time.
function sameWord(dv, p, q, len) {
  const end = p + len - 4;
  while (p <= end) {
    if (dv.getInt32(p, true) !== dv.getInt32(q, true)) return false;
    p += 4;
    q += 4;
  }
  const rest = len & 3;
  if (rest === 0) return true;
  return ((dv.getInt32(p, true) ^ dv.getInt32(q, true)) & ~(-1 << (rest << 3))) === 0;
}

// A table of twice the slots holding every entry of tab.
function grow(tab, shift) {
  if (!warm && ++growCalls === 1) optimizeNext(rehash);
  return rehash(tab, shift);
}

function rehash(tab, shift) {
  const t = new Int32Array(tab.length * 2);
  const wrap = t.length - 1;
  for (let o = 0; o < tab.length; o += 4) {
    const c = tab[o + 3];
    if (c === 0) continue;
    const a0 = tab[o];
    const a1 = tab[o + 1];
    const a2 = tab[o + 2];
    let d = (Math.imul(a0 ^ Math.imul(a1 ^ Math.imul(a2 < 0 ? -1 : a2, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift) << 2;
    while (t[d + 3] !== 0) d = (d + 4) & wrap;
    t[d] = a0;
    t[d + 1] = a1;
    t[d + 2] = a2;
    t[d + 3] = c;
  }
  return t;
}

// Chunk j of the word in slot b: its key's chunk for a short word, else read from the input
// (masked to the word's length), zero past the word's end.
function chunkOf(tab, dv, b, j) {
  const k2 = tab[b + 2];
  if (k2 >= 0) return j < 3 ? tab[b + j] : 0;
  const len = tab[b + 1];
  const at = j << 2;
  if (at >= len) return 0;
  const x = dv.getInt32(~k2 + at, true);
  return len - at >= 4 ? x : x & ~(-1 << ((len - at) << 3));
}

// True when slot a ranks before slot b: higher count, then the word first in byte order
// (a word that begins another comes first).
function before(tab, dv, a, b) {
  if (!warm && ++tieCalls === 256) optimizeNext(before);
  const ca = tab[a + 3];
  const cb = tab[b + 3];
  if (ca !== cb) return ca > cb;
  if (tab[a + 2] < 0 || tab[b + 2] < 0) return beforeLong(tab, dv, a, b);
  // Two short words: their keys are their chunks, zero past the end.
  for (let j = 0; j < 3; j++) {
    const x = tab[a + j];
    const y = tab[b + j];
    if (x !== y) {
      // Compare big-endian, so in byte order (letters are below 0x80: never negative).
      const bx = (x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24);
      const by = (y << 24) | ((y & 0xff00) << 8) | ((y >>> 8) & 0xff00) | (y >>> 24);
      return bx < by;
    }
  }
  return false;
}

// before() for equal counts where a word is long: compares chunk by chunk from the input.
function beforeLong(tab, dv, a, b) {
  for (let j = 0; ; j++) {
    const x = chunkOf(tab, dv, a, j);
    const y = chunkOf(tab, dv, b, j);
    if (x !== y) {
      // Compare big-endian, so in byte order (letters are below 0x80: never negative).
      const bx = (x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24);
      const by = (y << 24) | ((y & 0xff00) << 8) | ((y >>> 8) & 0xff00) | (y >>> 24);
      return bx < by;
    }
    if (x === 0 || (x & 0xff000000) === 0) return false; // both words end here: equal
  }
}

// Counts every word of buf[0, n) in a table of `slots` slots to start with (a power of two),
// then picks the best ten. Returns the table and the best ten as slot offsets into it.
function solve(buf, n, slots) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  let shift = 32 - (31 - Math.clz32(slots));
  let tab = new Int32Array(slots * 4);
  let wrap = tab.length - 1;
  let left = slots >> 1;
  let i = 0;
  for (;;) {
    while (buf[i] <= 32) i++;
    if (i >= n) break;
    const s = i;
    let k0 = dv.getInt32(i, true);
    let k1 = 0;
    let k2 = 0;
    let t = ~k0 & 0x40404040;
    if (t !== 0) {
      const e = (31 - Math.clz32(t & -t)) >> 3; // first whitespace byte
      i += e;
      k0 &= ~(-1 << (e << 3));
    } else {
      k1 = dv.getInt32(i + 4, true);
      t = ~k1 & 0x40404040;
      if (t !== 0) {
        const e = (31 - Math.clz32(t & -t)) >> 3;
        i += 4 + e;
        k1 &= ~(-1 << (e << 3));
      } else {
        k2 = dv.getInt32(i + 8, true);
        t = ~k2 & 0x40404040;
        if (t !== 0) {
          const e = (31 - Math.clz32(t & -t)) >> 3;
          i += 8 + e;
          k2 &= ~(-1 << (e << 3));
        } else if (buf[i + 12] <= 32) {
          i += 12; // exactly 12 letters: three full chunks
        } else {
          i = longWord(dv, s, k0, k1, k2);
          k0 = longHash;
          k1 = i - s;
          k2 = -1;
        }
      }
    }
    // Fibonacci hashing: the top bits of the product depend on every bit of the key. A long
    // word hashes with -1 as its third part (rehash does the same with its stored offset).
    let b = (Math.imul(k0 ^ Math.imul(k1 ^ Math.imul(k2, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift) << 2;
    for (;;) {
      const c = tab[b + 3];
      if (c === 0) {
        tab[b] = k0;
        tab[b + 1] = k1;
        tab[b + 2] = k2 < 0 ? ~s : k2; // ~s is -(s + 1), with no -0 for s = 0
        tab[b + 3] = 1;
        if (--left === 0) {
          tab = grow(tab, shift - 1);
          shift--;
          wrap = tab.length - 1;
          left = tab.length >> 4; // half the new slots, less the half already used
        }
        break;
      }
      if (tab[b] === k0 && tab[b + 1] === k1) {
        const x = tab[b + 2];
        if (k2 >= 0 ? x === k2 : x < 0 && sameWord(dv, ~x, s, k1)) {
          tab[b + 3] = c + 1;
          break;
        }
      }
      b = (b + 4) & wrap;
    }
  }

  // The best ten, kept sorted in top[0, k).
  const top = new Int32Array(11);
  let k = 0;
  let min = 1; // the 10th's count once ten are held
  for (let b = 0; b < tab.length; b += 4) {
    const c = tab[b + 3];
    if (c < min) continue;
    let j;
    if (k < 10) j = k++;
    else if (c > min || before(tab, dv, b, top[9])) j = 9;
    else continue;
    while (j > 0 && (c > tab[top[j - 1] + 3] || (c === tab[top[j - 1] + 3] && before(tab, dv, b, top[j - 1])))) {
      top[j] = top[j - 1];
      j--;
    }
    top[j] = b;
    if (k === 10) min = tab[top[9] + 3];
  }
  top[10] = k;
  return { tab, top };
}

// The answer's text: each word, a space and its count.
function answer(r, buf) {
  const tab = r.tab;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  let out = '';
  for (let j = 0; j < r.top[10]; j++) {
    const b = r.top[j];
    let w = '';
    for (let q = 0; ; q++) {
      let x = chunkOf(tab, dv, b, q);
      if (x === 0) break;
      for (; x !== 0; x >>>= 8) w += String.fromCharCode(x & 0xff);
    }
    out += w + ' ' + tab[b + 3] + '\n';
  }
  return out;
}

// The warm-up text: every word length from 1 to 17, words of 12 and 16, words that begin one
// another, long words that repeat and tie, runs of each whitespace byte, and more distinct
// words than a 4-slot table holds, so it grows.
function warmUp() {
  const text =
    '\t a ab abc abcd abcde abcdef abcdefg abcdefgh abcdefghi abcdefghij abcdefghijk abcdefghijkl\r\n' +
    'abcdefghijklm abcdefghijklmn abcdefghijklmno abcdefghijklmnop abcdefghijklmnopq b ba bab baba\n' +
    'abcdefghijklmnop abcdefghijklm abcdefghijklmnopq abcdefghijklmnoq abcd abc zz zz zz q a\r\r  b ' +
    'abcdefghijklmnoq abcdefghijklmnopq abcdefghijkl abcdefghijkl abcdefghijk abcdefghijk abcdefgh';
  const n = text.length;
  const buf = Buffer.allocUnsafe(n + PAD);
  buf.latin1Write(text, 0);
  buf.fill(32, n, n + PAD);
  buf[n + 1] = 97;
  answer(solve(buf, n, 4), buf);
  answer(solve(buf, n, 4), buf);
  warm = false;
  optimizeNext(solve);
}

function readInput(path) {
  const fd = fs.openSync(path, 'r');
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.allocUnsafe(size + PAD);
  let n = 0;
  while (n < size) {
    const r = fs.readSync(fd, buf, n, size - n, n);
    if (r <= 0) break;
    n += r;
  }
  fs.closeSync(fd);
  buf.fill(32, n, n + PAD);
  buf[n + 1] = 97;
  return { buf, n };
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
warmUp();
for (const name of fs.readdirSync(inDir)) {
  if (!name.endsWith('.in')) continue;
  const { buf, n } = readInput(inDir + '/' + name);
  fs.writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', answer(solve(buf, n, 1 << 16), buf), 'latin1');
}
