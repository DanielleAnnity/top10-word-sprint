'use strict';
// Top-10 word frequency for make.fun's "Fastest Top-10 Word Frequency Sprint in Node".
// main.ts loads this file. It reads the one file in /input (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>.out: the ten most frequent words, count descending, then byte order ascending.
//
// How it counts:
// - The input is read four bytes at a time through a DataView. Every letter a-z has bit 0x40
//   set and no whitespace byte (space, tab, LF, CR) does, so ~x & 0x40404040 marks the
//   whitespace in a 4-byte chunk and its lowest set bit gives where the word ends.
// - A word of up to 12 letters is its own key: its three little-endian chunks, with the bytes
//   past the word masked to zero (letters are never zero, so the key also fixes the length).
//   Equal keys mean equal words; no byte comparison is needed.
// - A word of 13 letters or more is keyed by a hash of all its chunks and its length, and keeps
//   ~offset = -(offset + 1) of its first occurrence where a short word keeps its third chunk (a
//   real chunk is never negative). Every hash match is confirmed byte for byte against that
//   first occurrence, so different words are never merged.
// - The words live densely in ent, 4 int32s a word: key0, key1, key2, count. An open-addressing
//   index of int32s, idx, holds each word's offset in ent plus 4 (0 for an empty slot).
//
// How it stays fast in a short process: Node runs this once per test, so V8's optimizing
// compiler (TurboFan) works while the test runs and its compile time counts as much as the
// counting. So:
// - The hot loop is one small function, count(): words of up to 12 letters only. Long words
//   are counted in longWord(), and count() returns to solve() when the index must grow, so it
//   never has to handle a table that changes under it.
// - A warm-up over a small built-in text first takes every path through count(), then it is
//   compiled once, at once, with that complete feedback: code compiled before a path ever ran
//   would treat it as unreachable and be thrown away when the path is first taken.
// - The rare paths are compiled only when a test uses them enough to repay the compile; the
//   rest run unoptimized, kept from being compiled on a background thread, whose CPU time
//   would count too.
// This uses V8's %OptimizeFunctionOnNextCall and related natives, enabled at run time by the
// setFlagsFromString of Node's built-in v8 binding. If that is unavailable the program still
// runs the same way, only with V8's usual tiering.

const fs = require('fs');

// Optimize `f` on its next call (or do nothing when V8's natives syntax is unavailable).
let optimizeNext = function (f) {};
try {
  process.noDeprecation = true; // process.binding('v8') is the light way to reach setFlagsFromString
  const setFlags = process.binding('v8').setFlagsFromString;
  setFlags('--allow-natives-syntax');
  // Calls out of count() stay calls: rare paths are not compiled into it.
  setFlags('--no-turbo-inlining');
  setFlags('--no-turbo-loop-peeling');
  const prepare = new Function('f', '%PrepareFunctionForOptimization(f)');
  optimizeNext = new Function('f', '%OptimizeFunctionOnNextCall(f)');
  // The ranking runs once a test, over the words or the ties: never worth a compile.
  const neverOptimize = new Function('f', '%NeverOptimizeFunction(f)');
  for (const f of [pick, beforeLong, chunkOf]) neverOptimize(f);
  // V8's quick baseline code for what runs unoptimized.
  const baseline = new Function('f', '%CompileBaseline(f)');
  for (const f of [pick, before, beforeLong, chunkOf, answer]) baseline(f);
  prepare(count);
} catch (e) {}

const PAD = 16; // bytes after the text: a space, a letter that stops the whitespace skip, room for reads

let warm = true; // still warming up: compile nothing yet
let usedOut = 0; // count()'s second result: the int32s of ent in use
let longNew = 0; // longWord()'s second result: 4 when its word was new, else 0
let textEnd = 0; // the length of the text being counted
// Work after the warm-up that decides when a rare path is compiled.
let longWork = 0; // long words so far, each 32 plus its length (-1 once longWord is compiled)
const LONG_COMPILE = 1 << 18; // long-word work that costs about as much as compiling longWord
let growCalls = 0;
let tieCalls = 0;

// Counts the words of buf from offset i, until the text ends at n or ent is full; returns the
// offset where it stopped and sets usedOut. Words of up to 12 letters are counted here.
function count(buf, dv, idx, ent, n, i, shift, used) {
  const wrap = idx.length - 1;
  const full = ent.length;
  words: for (;;) {
    while (buf[i] <= 32) i++;
    if (i >= n) break;
    let k0 = dv.getInt32(i, true);
    let k1 = 0;
    let k2 = 0;
    const t0 = ~k0 & 0x40404040; // whitespace bytes of the first chunk
    if (t0 !== 0) {
      // Up to 3 letters. ((t & -t) >>> 6) - 1 keeps the bytes before the first whitespace.
      k0 &= ((t0 & -t0) >>> 6) - 1;
      i += 1 + ((31 - Math.clz32(t0 & -t0)) >> 3); // past the word and the whitespace byte after it
    } else {
      k1 = dv.getInt32(i + 4, true);
      k2 = dv.getInt32(i + 8, true);
      const t1 = ~k1 & 0x40404040;
      const t2 = ~k2 & 0x40404040;
      if ((t1 | t2) !== 0) {
        // 4 to 11 letters, without branching on which chunk the word ends in.
        const z = ~((t1 | -t1) >> 31); // -1 when chunk 1 is all letters, else 0
        k1 &= ((t1 & -t1) >>> 6) - 1;
        k2 &= (((t2 & -t2) >>> 6) - 1) & z;
        const t = (t1 & ~z) | (t2 & z); // the chunk where the word ends
        i += 5 + (4 & z) + ((31 - Math.clz32(t & -t)) >> 3);
      } else if (buf[i + 12] <= 32) {
        i += 13; // exactly 12 letters
      } else {
        i = longWord(dv, idx, ent, used, i, shift, k0, k1, k2) + 1;
        if ((used += longNew) === full) break;
        continue;
      }
    }
    // Fibonacci hashing: the top bits of the product depend on every bit of the key.
    let b = Math.imul(k0 ^ Math.imul(k1 ^ Math.imul(k2, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift;
    for (;;) {
      const o = idx[b] - 4;
      if (o < 0) {
        ent[used] = k0;
        ent[used + 1] = k1;
        ent[used + 2] = k2;
        ent[used + 3] = 1;
        used += 4;
        idx[b] = used;
        if (used === full) break words;
        break;
      }
      if (ent[o] === k0 && ent[o + 1] === k1 && ent[o + 2] === k2) {
        ent[o + 3]++;
        break;
      }
      b = (b + 1) & wrap;
    }
  }
  usedOut = used;
  return i;
}

// A word of 13 letters or more at s, whose first 12 letters are k0, k1, k2: counts it, sets
// longNew and returns the offset of the whitespace byte just past it.
function longWord(dv, idx, ent, used, s, shift, k0, k1, k2) {
  let h = Math.imul(k0, 0x9e3779b1) ^ Math.imul(k1, 0x85ebca77) ^ k2;
  let i = s + 12;
  let x = dv.getInt32(i, true);
  let t = ~x & 0x40404040;
  while (t === 0) {
    h = Math.imul(h ^ x, 0x01000193);
    i += 4;
    x = dv.getInt32(i, true);
    t = ~x & 0x40404040;
  }
  // x is the chunk where the word ends, t its whitespace bytes.
  h = Math.imul(h ^ (x & (((t & -t) >>> 6) - 1)), 0x01000193);
  h ^= h >>> 13;
  const end = i + ((31 - Math.clz32(t & -t)) >> 3);
  const len = end - s;
  // Compiled once the long words still to come, projected from those so far, would cost more
  // run unoptimized than the compile: a word costs about as much as 32 letters plus its length.
  if (!warm && longWork >= 0 && (longWork += 32 + len) >= 4096 && longWork * (textEnd - s) >= LONG_COMPILE * s) {
    longWork = -1;
    optimizeNext(longWord);
  }
  const wrap = idx.length - 1;
  // The hash of the key (h, len, -1), as reindex() computes it.
  let b = Math.imul(h ^ Math.imul(len ^ Math.imul(-1, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift;
  for (;;) {
    const o = idx[b] - 4;
    if (o < 0) {
      ent[used] = h;
      ent[used + 1] = len;
      ent[used + 2] = ~s; // ~s is -(s + 1), with no -0 for s = 0
      ent[used + 3] = 1;
      idx[b] = used + 4;
      longNew = 4;
      return end;
    }
    const p = ent[o + 2];
    if (p < 0 && ent[o] === h && ent[o + 1] === len) {
      // Compare with the first occurrence at ~p, 8 bytes at a time.
      let q = ~p;
      let r = s;
      let left = len;
      while (left >= 8 && ((dv.getInt32(q, true) ^ dv.getInt32(r, true)) | (dv.getInt32(q + 4, true) ^ dv.getInt32(r + 4, true))) === 0) {
        q += 8;
        r += 8;
        left -= 8;
      }
      if (left < 8) {
        // The last 0 to 7 bytes: the masks keep only the word's own bytes.
        const lo = left >= 4 ? -1 : ~(-1 << (left << 3));
        const hi = left > 4 ? ~(-1 << ((left - 4) << 3)) : 0;
        if ((((dv.getInt32(q, true) ^ dv.getInt32(r, true)) & lo) | ((dv.getInt32(q + 4, true) ^ dv.getInt32(r + 4, true)) & hi)) === 0) {
          ent[o + 3]++;
          longNew = 0;
          return end;
        }
      }
    }
    b = (b + 1) & wrap;
  }
}

// An index of twice the slots of idx holding every word of ent[0, used).
function grow(idx, ent, used, shift) {
  if (!warm && ++growCalls === 1) optimizeNext(reindex);
  return reindex(new Int32Array(idx.length * 2), ent, used, shift);
}

// Puts every word of ent[0, used) into the empty index idx.
function reindex(idx, ent, used, shift) {
  const wrap = idx.length - 1;
  for (let o = 0; o < used; o += 4) {
    const a2 = ent[o + 2];
    let d = Math.imul(ent[o] ^ Math.imul(ent[o + 1] ^ Math.imul(a2 < 0 ? -1 : a2, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift;
    while (idx[d] !== 0) d = (d + 1) & wrap;
    idx[d] = o + 4;
  }
  return idx;
}

// Chunk j of the word at offset b of ent: its key's chunk for a short word, else read from the
// input (masked to the word's length), zero past the word's end.
function chunkOf(ent, dv, b, j) {
  const k2 = ent[b + 2];
  if (k2 >= 0) return j < 3 ? ent[b + j] : 0;
  const len = ent[b + 1];
  const at = j << 2;
  if (at >= len) return 0;
  const x = dv.getInt32(~k2 + at, true);
  return len - at >= 4 ? x : x & ~(-1 << ((len - at) << 3));
}

// True when word a ranks before word b: higher count, then the word first in byte order (a
// word that begins another comes first).
function before(ent, dv, a, b) {
  if (!warm && ++tieCalls === 4096) optimizeNext(before);
  const ca = ent[a + 3];
  const cb = ent[b + 3];
  if (ca !== cb) return ca > cb;
  if (ent[a + 2] < 0 || ent[b + 2] < 0) return beforeLong(ent, dv, a, b);
  // Two short words: their keys are their chunks, zero past the end.
  for (let j = 0; j < 3; j++) {
    const x = ent[a + j];
    const y = ent[b + j];
    if (x !== y) {
      // Compare big-endian, so in byte order (letters are below 0x80: never negative).
      const bx = (x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24);
      const by = (y << 24) | ((y & 0xff00) << 8) | ((y >>> 8) & 0xff00) | (y >>> 24);
      return bx < by;
    }
  }
  return false;
}

// before() for equal counts where a word is long: compares chunk by chunk.
function beforeLong(ent, dv, a, b) {
  for (let j = 0; ; j++) {
    const x = chunkOf(ent, dv, a, j);
    const y = chunkOf(ent, dv, b, j);
    if (x !== y) {
      // Compare big-endian, so in byte order (letters are below 0x80: never negative).
      const bx = (x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24);
      const by = (y << 24) | ((y & 0xff00) << 8) | ((y >>> 8) & 0xff00) | (y >>> 24);
      return bx < by;
    }
    if (x === 0 || (x & 0xff000000) === 0) return false; // both words end here: equal
  }
}

// The best ten words of ent[0, used), kept sorted as offsets in top[0, top[10]).
function pick(ent, dv, used) {
  const top = new Int32Array(11);
  let k = 0;
  let min = 1; // the 10th's count once ten are held
  for (let b = 0; b < used; b += 4) {
    const c = ent[b + 3];
    if (c < min) continue;
    let j;
    if (k < 10) j = k++;
    else if (c > min || before(ent, dv, b, top[9])) j = 9;
    else continue;
    while (j > 0 && (c > ent[top[j - 1] + 3] || (c === ent[top[j - 1] + 3] && before(ent, dv, b, top[j - 1])))) {
      top[j] = top[j - 1];
      j--;
    }
    top[j] = b;
    if (k === 10) min = ent[top[9] + 3];
  }
  top[10] = k;
  return top;
}

// Counts every word of buf[0, n) with an index of `slots` slots to start with (a power of two),
// then picks the best ten. Returns the words and the best ten as offsets into them.
function solve(buf, n, slots) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  let shift = 32 - (31 - Math.clz32(slots));
  let idx = new Int32Array(slots);
  let ent = new Int32Array(slots * 3); // room for 3/4 of slots words: idx is never more than 3/4 full
  let used = 0;
  let i = 0;
  textEnd = n;
  for (;;) {
    i = count(buf, dv, idx, ent, n, i, shift, used);
    used = usedOut;
    if (i >= n) break;
    // ent is full: twice the index and twice the room, then count on from i.
    idx = grow(idx, ent, used, shift - 1);
    shift--;
    const more = new Int32Array(ent.length * 2);
    more.set(ent);
    ent = more;
  }
  return { ent, top: pick(ent, dv, used) };
}

// The answer's text: each word, a space and its count.
function answer(r, buf) {
  const ent = r.ent;
  let out = '';
  for (let j = 0; j < r.top[10]; j++) {
    const b = r.top[j];
    let w = '';
    if (ent[b + 2] < 0) {
      w = buf.toString('latin1', ~ent[b + 2], ~ent[b + 2] + ent[b + 1]); // a long word, from the input
    } else {
      for (let q = 0; q < 3; q++) {
        for (let x = ent[b + q]; x !== 0; x >>>= 8) w += String.fromCharCode(x & 0xff);
      }
    }
    out += w + ' ' + ent[b + 3] + '\n';
  }
  return out;
}

// The warm-up text: every word length from 1 to 17 and longer, words of exactly 12, words that
// begin one another, long words that repeat and tie, runs of each whitespace byte, and more
// distinct words than a 4-slot index holds, so it grows.
function warmUp() {
  const text =
    '\t a ab abc abcd abcde abcdef abcdefg abcdefgh abcdefghi abcdefghij abcdefghijk abcdefghijkl\r\n' +
    'abcdefghijklm abcdefghijklmn abcdefghijklmno abcdefghijklmnop abcdefghijklmnopq b ba bab baba\n' +
    'abcdefghijklmnop abcdefghijklm abcdefghijklmnopq abcdefghijklmnoq abcd abc zz zz zz q a\r\r  b ' +
    'abcdefghijklmnoq abcdefghijklmnopq abcdefghijkl abcdefghijkl abcdefghijk abcdefghijk abcdefgh\n' +
    'abcdefghijklmnopqrstu abcdefghijklmnopqrstuvwxyzabcd abcdefghijklmnopqrstuvwxyzabcdefghijklmn\n' +
    'abcdefghijklmnopqrstuvwxyzabcd abcdefghijklmnopqrstu abcdefghijklmnopqrstuvwxyzabcdefghijklmn';
  const n = text.length;
  const buf = Buffer.allocUnsafe(n + PAD);
  buf.write(text, 0, 'latin1');
  buf.fill(32, n, n + PAD);
  buf[n + 1] = 97;
  answer(solve(buf, n, 4), buf);
  warm = false;
  optimizeNext(count);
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
  fs.writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', answer(solve(buf, n, 1 << 17), buf), 'latin1');
}
