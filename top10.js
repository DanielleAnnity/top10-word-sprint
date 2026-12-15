'use strict';
// Top-10 word frequency for make.fun's "Fastest Top-10 Word Frequency Sprint in Node".
// main.ts loads this file. It reads the one file in /input (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>.out: the ten most frequent words, count descending, then byte order ascending.
//
// The counting runs in a small WebAssembly module, through Node's built-in WebAssembly global.
// Each test is a fresh process, so compile time counts as much as the counting: V8 compiles
// this module with its baseline compiler (Liftoff) in a fraction of a millisecond, where its
// optimizing compiler took 4 to 9 ms for the same loop written in JavaScript.
//
// The module's source is wasm/module.js, in the WebAssembly text format, and wasm/asm.js
// assembles it. `node wasm/build.js` writes the bytes into WASM below, and
// `node wasm/build.js --check` confirms that they are the source's.
//
// How it counts (wasm/module.js has the details):
// - The text is read 8 bytes at a time. Every letter a-z has bit 0x40 set and no whitespace byte
//   does, so ~x & 0x4040404040404040 marks the whitespace bytes of x, and its lowest set bit
//   where the word ends.
// - A word of up to 15 letters is its own key: its two 8-byte chunks, zero past its end. Equal
//   keys are equal words, with no bytes to compare. A longer word is keyed by a hash of all its
//   letters and its length, and every hash match is confirmed byte for byte against the word's
//   first occurrence, so different words are never merged.
// - The words live densely in memory, 24 bytes each (two key chunks, count, length), found
//   through an open-addressing index of 4-byte slots that doubles when 3/4 full.
// - The ten best are picked in one pass over the words, ties broken by comparing the words a
//   chunk at a time.

const fs = require('fs');

// Liftoff code only. With tiering, V8 would also compile the hot function with its optimizing
// compiler, on a background thread whose CPU time counts too, for a function called once.
try {
  process.noDeprecation = true; // process.binding('v8') is the light way to reach setFlagsFromString
  process.binding('v8').setFlagsFromString('--liftoff-only');
} catch (e) {}

const BITS = 17; // the index starts with 2^17 slots
const PAD = 32; // after the text: a space, then zeros (a stop for the whitespace skip, room for 8-byte reads)

// Written by wasm/build.js from wasm/module.js.
const WASM = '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';

const wasm = new WebAssembly.Module(Buffer.from(WASM, 'base64'));

// The answer's text for the file at path.
function solve(path) {
  const fd = fs.openSync(path, 'r');
  const size = fs.fstatSync(fd).size;
  // Memory: the text and PAD, the top-ten list at top, then the words and the index from ent.
  const top = (size + PAD + 7) & ~7;
  const ent = top + 64;
  const mem = new WebAssembly.Memory({ initial: Math.ceil((ent + (22 << BITS)) / 65536) });
  const buf = Buffer.from(mem.buffer, 0, size + PAD);
  let n = 0;
  while (n < size) {
    const r = fs.readSync(fd, buf, n, size - n, n);
    if (r <= 0) break;
    n += r;
  }
  fs.closeSync(fd);
  buf[n] = 32; // then zeros: new memory is zeroed
  const k = new WebAssembly.Instance(wasm, { m: { mem } }).exports.run(n, top, ent, BITS);
  // Views made after the run: the module grows the memory when the words outgrow it.
  const bytes = Buffer.from(mem.buffer);
  const i32 = new Int32Array(mem.buffer);
  let out = '';
  for (let j = 0; j < k; j++) {
    const e = i32[(top >> 2) + j]; // the word's address: key0 at e, key1 at e + 8, count, len
    const w = e >> 2;
    let word;
    if (i32[w + 3] < 0) {
      // A long word: key1 is ~offset of its first occurrence in the text.
      const at = ~i32[w + 2];
      word = bytes.latin1Slice(at, at + i32[w + 5]);
    } else {
      // A short word: its keys are its letters, then zeros.
      let len = 0;
      while (len < 16 && bytes[e + len] !== 0) len++;
      word = bytes.latin1Slice(e, e + len);
    }
    out += word + ' ' + i32[w + 4] + '\n';
  }
  return out;
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
for (const name of fs.readdirSync(inDir)) {
  if (!name.endsWith('.in')) continue;
  fs.writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', solve(inDir + '/' + name), 'latin1');
}
