'use strict';
// Top-10 word frequency for make.fun's "Fastest Top-10 Word Frequency Sprint in Node".
// main.ts loads this file. It reads the one file in /input (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>.out: the ten most frequent words, count descending, then byte order ascending.
//
// The counting is written in asm.js: the subset of JavaScript in which every value is a 32-bit
// integer (x | 0) and memory is one ArrayBuffer. It is plain JavaScript and would run as such
// anywhere; V8 also recognizes it and compiles it ahead of its first call, with no warm-up, no
// type feedback and no deoptimization, which matters when every test is a fresh process.
//
// How it counts:
// - The text is read four bytes at a time. Every letter a-z has bit 0x40 set and no whitespace
//   byte (space, tab, LF, CR) does, so ~x & 0x40404040 marks the whitespace in a 4-byte chunk
//   and its lowest set bit where the word ends. asm.js reads memory only at multiples of 4, so a
//   chunk at any offset is put together from the two aligned words it straddles.
// - A word of 1 to 3 letters is counted in a direct table: 5 bits a letter make its slot.
// - A word of 4 to 12 letters is its own key: its three chunks, zero past its end (letters are
//   never zero, so the key also fixes the length). Equal keys are equal words: no bytes to
//   compare. These words are kept densely, 16 bytes each (three key chunks, count), found
//   through an open-addressing index of 4-byte slots that doubles when 3/4 full.
// - A longer word is keyed by a hash of all its letters and its length, and keeps
//   ~offset = -(offset + 1) of its first occurrence where a short word keeps its third chunk
//   (which is never negative). Every hash match is confirmed byte for byte against that first
//   occurrence, so different words are never merged.
// - The ten best are picked in one pass over the words.

const fs = require('fs');

// V8 compiles asm.js with its optimizing compiler (TurboFan) when a function is first called,
// once per test. These flags trim that compile: no loop unrolling or peeling, and none of the
// extra graph optimizations it gives such code, which cost more than they save in code run once;
// and no stack checks in loops, which only serve interrupts this program never takes.
try {
  process.noDeprecation = true; // process.binding('v8') is the light way to reach setFlagsFromString
  process.binding('v8').setFlagsFromString(
    '--no-wasm-opt --no-wasm-loop-unrolling --no-wasm-loop-peeling --no-wasm-stack-checks'
  );
} catch (e) {}

// The counting module. Memory, laid out by solve(): the text from 0, then a space and zeros
// (which stop the whitespace skip); the top-ten list at top; the direct table; the words,
// upward; the index at the end of memory, downward (a bigger index takes the old one's place).
// Every function is compiled when first called, so the rare paths cost nothing until used.
function Counter(stdlib, foreign, heap) {
  'use asm';
  var H8 = new stdlib.Uint8Array(heap);
  var H32 = new stdlib.Int32Array(heap);
  var imul = stdlib.Math.imul;
  var clz32 = stdlib.Math.clz32;

  var dt = 0; // the direct table: a count for each word of 1 to 3 letters
  var ent = 0; // the first word
  var end = 0; // past the last word
  var lim = 0; // where the words must stop: the index is then 3/4 full (or memory is)
  var idx = 0; // the index: a word's address per slot, or 0
  var maskb = 0; // the index's size in bytes, less 1
  var shift = 0; // 32 less log2 of the index's slots
  var hend = 0; // the end of memory

  // The 4 bytes at p, which need not be a multiple of 4.
  function ld(p) {
    p = p | 0;
    var s = 0;
    s = (p & 3) << 3;
    return (H32[p >> 2] >>> s | H32[(p + 4) >> 2] << (31 - s) << 1) | 0;
  }

  // Chunk j of the word at e, zero past its end.
  function chunk(e, j) {
    e = e | 0;
    j = j | 0;
    var k2 = 0;
    var len = 0;
    var at = 0;
    var y = 0;
    k2 = H32[(e + 8) >> 2] | 0;
    if ((k2 | 0) >= 0) {
      if ((j | 0) < 3) return H32[(e + (j << 2)) >> 2] | 0;
      return 0;
    }
    len = H32[(e + 4) >> 2] | 0;
    at = j << 2;
    if ((at | 0) >= (len | 0)) return 0;
    y = ld((~k2 + at) | 0) | 0;
    len = (len - at) | 0;
    if ((len | 0) >= 4) return y | 0;
    return (y & ~(-1 << (len << 3))) | 0;
  }

  // before() for equal counts where a word is long: compares the words chunk by chunk.
  function beforeLong(a, b) {
    a = a | 0;
    b = b | 0;
    var j = 0;
    var x = 0;
    var y = 0;
    var s = 0;
    for (;;) {
      x = chunk(a, j) | 0;
      y = chunk(b, j) | 0;
      if ((x | 0) != (y | 0)) {
        // The first byte that differs decides.
        s = (31 - clz32((x ^ y) & -(x ^ y))) & 24;
        return ((x >>> s & 255) < (y >>> s & 255)) | 0;
      }
      if (!(x >>> 24)) return 0; // both words end here
      j = (j + 1) | 0;
    }
    return 0;
  }

  // 1 when the word at a ranks before the word at b: a higher count, or an equal count and
  // first in byte order (a word that begins another comes first).
  function before(a, b) {
    a = a | 0;
    b = b | 0;
    var ca = 0;
    var cb = 0;
    var j = 0;
    var x = 0;
    var y = 0;
    var s = 0;
    ca = H32[(a + 12) >> 2] | 0;
    cb = H32[(b + 12) >> 2] | 0;
    if ((ca | 0) != (cb | 0)) return ((ca | 0) > (cb | 0)) | 0;
    if ((H32[(a + 8) >> 2] | H32[(b + 8) >> 2]) < 0) return beforeLong(a, b) | 0;
    // Two words of up to 12 letters: their keys are their chunks, zero past the end.
    for (j = 0; (j | 0) < 12; j = (j + 4) | 0) {
      x = H32[(a + j) >> 2] | 0;
      y = H32[(b + j) >> 2] | 0;
      if ((x | 0) != (y | 0)) {
        // The first byte that differs decides.
        s = (31 - clz32((x ^ y) & -(x ^ y))) & 24;
        return ((x >>> s & 255) < (y >>> s & 255)) | 0;
      }
    }
    return 0;
  }

  // The best ten words, sorted, as addresses from top; returns how many.
  function pick(top) {
    top = top | 0;
    var e = 0;
    var k = 0;
    var min = 1;
    var c = 0;
    var j = 0;
    var p = 0;
    for (e = ent; (e | 0) < (end | 0); e = (e + 16) | 0) {
      c = H32[(e + 12) >> 2] | 0;
      if ((c | 0) < (min | 0)) continue;
      if ((k | 0) < 10) {
        j = k;
        k = (k + 1) | 0;
      } else {
        if (!(before(e, H32[(top + 36) >> 2] | 0) | 0)) continue;
        j = 9;
      }
      while ((j | 0) > 0) {
        p = H32[(top + (j << 2) - 4) >> 2] | 0;
        if (!(before(e, p) | 0)) break;
        H32[(top + (j << 2)) >> 2] = p;
        j = (j - 1) | 0;
      }
      H32[(top + (j << 2)) >> 2] = e;
      if ((k | 0) == 10) min = H32[((H32[(top + 36) >> 2] | 0) + 12) >> 2] | 0;
    }
    return k | 0;
  }

  // A word of 13 letters or more at s, whose first 12 letters are k0, k1, k2: counts it and
  // returns the offset just past the whitespace byte after it.
  function longWord(s, k0, k1, k2) {
    s = s | 0;
    k0 = k0 | 0;
    k1 = k1 | 0;
    k2 = k2 | 0;
    var h = 0;
    var sft = 0;
    var p = 0;
    var a = 0;
    var b = 0;
    var x = 0;
    var t = 0;
    var stop = 0;
    var len = 0;
    var o = 0;
    var e = 0;
    var q = 0;
    var qs = 0;
    var r = 0;
    var qx = 0;
    var qy = 0;
    var rx = 0;
    var ry = 0;
    var left = 0;
    h = imul(k0, 0x9e3779b1) ^ imul(k1, 0x85ebca77) ^ k2;
    // The rest of the word, a chunk at a time from aligned words: chunk p - 4 + (s & 3).
    sft = (s & 3) << 3;
    p = (s + 12) & -4;
    a = H32[p >> 2] | 0;
    for (;;) {
      p = (p + 4) | 0;
      b = H32[p >> 2] | 0;
      x = a >>> sft | b << (31 - sft) << 1;
      t = ~x & 0x40404040;
      if (t) break;
      h = (h << 5 | h >>> 27) ^ x;
      a = b;
    }
    // x is the chunk where the word ends, t its whitespace bytes.
    h = (h << 5 | h >>> 27) ^ (x & (((t & -t) >>> 6) - 1));
    h = imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = h ^ (h >>> 13);
    stop = (p - 4 + (s & 3) + ((31 - clz32(t & -t)) >> 3)) | 0;
    len = (stop - s) | 0;
    // The slot of the key (h, len, -1), as grow() computes it.
    o = imul(h ^ imul(len ^ -668265263, 0x165667b1), 0x9e3779b1) >>> shift << 2;
    for (;;) {
      e = H32[(idx + o) >> 2] | 0;
      if (!e) {
        H32[(idx + o) >> 2] = end;
        H32[end >> 2] = h;
        H32[(end + 4) >> 2] = len;
        H32[(end + 8) >> 2] = ~s;
        H32[(end + 12) >> 2] = 1;
        end = (end + 16) | 0;
        return (stop + 1) | 0;
      }
      q = H32[(e + 8) >> 2] | 0;
      if ((q | 0) < 0 & (H32[e >> 2] | 0) == (h | 0) & (H32[(e + 4) >> 2] | 0) == (len | 0)) {
        // Compared with its first occurrence at ~q, both read a chunk at a time from aligned
        // words.
        q = ~q;
        qs = (q & 3) << 3;
        q = q & -4;
        r = s & -4;
        qx = H32[q >> 2] | 0;
        rx = H32[r >> 2] | 0;
        left = len;
        for (;;) {
          q = (q + 4) | 0;
          r = (r + 4) | 0;
          qy = H32[q >> 2] | 0;
          ry = H32[r >> 2] | 0;
          a = qx >>> qs | qy << (31 - qs) << 1;
          b = rx >>> sft | ry << (31 - sft) << 1;
          if ((left | 0) < 4) {
            // The last 0 to 3 bytes.
            if (!((a ^ b) & ~(-1 << (left << 3)))) {
              H32[(e + 12) >> 2] = (H32[(e + 12) >> 2] | 0) + 1;
              return (stop + 1) | 0;
            }
            break;
          }
          if ((a | 0) != (b | 0)) break;
          left = (left - 4) | 0;
          qx = qy;
          rx = ry;
        }
      }
      o = (o + 4) & maskb;
    }
    return 0;
  }

  // Twice the index, in the old one's place and below it, with every word put in it again.
  // Returns 0 when memory has no room for it.
  function grow() {
    var size = 0;
    var base = 0;
    var room = 0;
    var p = 0;
    var e = 0;
    var o = 0;
    var c = 0;
    var m = 0;
    size = (maskb + 1) << 1;
    base = (hend - size) | 0;
    room = (ent + imul(size, 3)) | 0; // 3/4 of the slots, 16 bytes a word
    if ((room | 0) > (base | 0)) room = (ent + ((base - ent) & -16)) | 0;
    if ((room | 0) <= (end | 0)) return 0;
    // The old index is zeroed; the memory below it has never been used.
    for (p = idx; (p | 0) < (hend | 0); p = (p + 16) | 0) {
      H32[p >> 2] = 0;
      H32[(p + 4) >> 2] = 0;
      H32[(p + 8) >> 2] = 0;
      H32[(p + 12) >> 2] = 0;
    }
    m = (size - 1) | 0;
    shift = (shift - 1) | 0;
    for (e = ent; (e | 0) < (end | 0); e = (e + 16) | 0) {
      c = H32[(e + 8) >> 2] | 0;
      if ((c | 0) < 0) c = -1; // a long word's key is (hash, length, -1)
      o = imul(H32[e >> 2] ^ imul(H32[(e + 4) >> 2] ^ imul(c, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> shift << 2;
      while (H32[(base + o) >> 2] | 0) o = (o + 4) & m;
      H32[(base + o) >> 2] = e;
    }
    idx = base;
    maskb = m;
    lim = room;
    return 1;
  }

  // Counts the words of the text [0, n); returns -1 when memory runs out, else 0.
  function count(n) {
    n = n | 0;
    var i = 0;
    var s = 0;
    var b = 0;
    var c = 0;
    var k0 = 0;
    var k1 = 0;
    var k2 = 0;
    var t0 = 0;
    var t1 = 0;
    var t2 = 0;
    var t = 0;
    var z = 0;
    var o = 0;
    var e = 0;
    var d = 0;
    var dd = 0;
    var ix = 0;
    var mb = 0;
    var sh = 0;
    var en = 0;
    var li = 0;
    dd = dt;
    ix = idx;
    mb = maskb;
    sh = shift;
    en = end;
    li = lim;
    for (;;) {
      s = (i & 3) << 3;
      b = H32[(i + 4) >> 2] | 0;
      k0 = H32[i >> 2] >>> s | b << (31 - s) << 1;
      t0 = ~k0 & 0x40404040;
      if (t0 & 64) {
        // Whitespace at i, or the zeros after the text: skip bytes 1 to 32.
        do i = (i + 1) | 0; while ((((H8[i] | 0) - 1) >>> 0) < 32);
        if ((i | 0) >= (n | 0)) break;
        continue;
      }
      if (t0) {
        // 1 to 3 letters. ((t & -t) >>> 6) - 1 keeps the bytes before the first whitespace,
        // and the low 5 bits of each are its slot in the direct table.
        k0 = k0 & (((t0 & -t0) >>> 6) - 1);
        d = (dd + (k0 << 2 & 124 | k0 >>> 1 & 3968 | k0 >>> 4 & 126976)) | 0;
        H32[d >> 2] = (H32[d >> 2] | 0) + 1;
        i = (i + 1 + ((31 - clz32(t0 & -t0)) >> 3)) | 0; // past the word and the byte after it
        continue;
      }
      c = H32[(i + 8) >> 2] | 0;
      k1 = b >>> s | c << (31 - s) << 1;
      k2 = c >>> s | H32[(i + 12) >> 2] << (31 - s) << 1;
      t1 = ~k1 & 0x40404040;
      t2 = ~k2 & 0x40404040;
      if (t1 | t2) {
        // 4 to 11 letters, without branching on which chunk the word ends in.
        z = ~((t1 | -t1) >> 31); // -1 when chunk 1 is all letters, else 0
        k1 = k1 & (((t1 & -t1) >>> 6) - 1);
        k2 = k2 & (((t2 & -t2) >>> 6) - 1) & z;
        t = t1 & ~z | t2 & z; // the chunk where the word ends
        i = (i + 5 + (4 & z) + ((31 - clz32(t & -t)) >> 3)) | 0;
      } else if ((H8[(i + 12) | 0] | 0) <= 32) {
        i = (i + 13) | 0; // exactly 12 letters
      } else {
        end = en;
        i = longWord(i, k0, k1, k2) | 0;
        en = end;
        if ((en | 0) == (li | 0)) {
          if (!(grow() | 0)) return -1;
          ix = idx;
          mb = maskb;
          sh = shift;
          li = lim;
        }
        continue;
      }
      // Fibonacci hashing: the top bits of the product depend on every bit of the key.
      o = imul(k0 ^ imul(k1 ^ imul(k2, 0x27d4eb2f), 0x165667b1), 0x9e3779b1) >>> sh << 2;
      for (;;) {
        e = H32[(ix + o) >> 2] | 0;
        if (!e) {
          H32[(ix + o) >> 2] = en;
          H32[en >> 2] = k0;
          H32[(en + 4) >> 2] = k1;
          H32[(en + 8) >> 2] = k2;
          H32[(en + 12) >> 2] = 1;
          en = (en + 16) | 0;
          if ((en | 0) == (li | 0)) {
            end = en;
            if (!(grow() | 0)) return -1;
            ix = idx;
            mb = maskb;
            sh = shift;
            li = lim;
          }
          break;
        }
        if ((H32[e >> 2] | 0) == (k0 | 0) & (H32[(e + 4) >> 2] | 0) == (k1 | 0) & (H32[(e + 8) >> 2] | 0) == (k2 | 0)) {
          H32[(e + 12) >> 2] = (H32[(e + 12) >> 2] | 0) + 1;
          break;
        }
        o = (o + 4) & mb;
      }
    }
    end = en;
    return 0;
  }

  // Counts the text [0, n) and puts the best ten at top; returns how many, or -1 when memory
  // runs out. The direct table (128 KiB) is at start, then the words; the index starts with
  // 2^bits slots at the end of memory.
  function run(n, top, start, bits, size) {
    n = n | 0;
    top = top | 0;
    start = start | 0;
    bits = bits | 0;
    size = size | 0;
    var d = 0;
    var c = 0;
    var k = 0;
    var v = 0;
    hend = size;
    dt = start;
    ent = (start + 131072) | 0;
    end = ent;
    idx = (size - (4 << bits)) | 0;
    maskb = ((4 << bits) - 1) | 0;
    shift = (32 - bits) | 0;
    lim = (ent + (12 << bits)) | 0;
    if ((lim | 0) > (idx | 0)) lim = (ent + ((idx - ent) & -16)) | 0;
    if ((count(n) | 0) < 0) return -1;
    // The words of the direct table join the others, their keys rebuilt from their slots.
    for (d = 0; (d | 0) < 32768; d = (d + 1) | 0) {
      c = H32[(dt + (d << 2)) >> 2] | 0;
      if (!c) continue;
      if (((end + 16) | 0) > (idx | 0)) return -1;
      k = d & 31 | 96;
      v = d >>> 5 & 31;
      if (v) k = k | (v | 96) << 8;
      v = d >>> 10;
      if (v) k = k | (v | 96) << 16;
      H32[end >> 2] = k;
      H32[(end + 4) >> 2] = 0;
      H32[(end + 8) >> 2] = 0;
      H32[(end + 12) >> 2] = c;
      end = (end + 16) | 0;
    }
    return pick(top) | 0;
  }

  return { run: run };
}

const BITS = 17; // the index starts with 2^17 slots
const PAD = 16; // after the text: a space, then zeros (which stop the whitespace skip)
const DIRECT = 131072; // the direct table's bytes
const SHORT = 18278; // the words of 1 to 3 letters a to z
// Memory beyond 48 MiB is avoided when it can be: V8 answers so much new outside memory with a
// full garbage collection.
const CAP = 48 << 20;

// The memory size asm.js takes: a power of two from 4 KiB to 16 MiB, or a multiple of 16 MiB.
function heapSize(need) {
  if (need > 1 << 24) return Math.ceil(need / (1 << 24)) * (1 << 24);
  let size = 1 << 12;
  while (size < need) size *= 2;
  return size;
}

// The answer's text for the file at path.
function solve(path) {
  const fd = fs.openSync(path, 'r');
  const size = fs.fstatSync(fd).size;
  const top = (size + PAD + 3) & ~3;
  const start = top + 40;
  // The most the words can need: a word for every 2 bytes, with an index to fit them all.
  const most = (size >> 1) + 2;
  let slots = 1 << BITS;
  while (slots * 3 <= most * 4) slots *= 2;
  const worst = start + DIRECT + (most + 1 + SHORT) * 16 + slots * 4;
  // Within CAP when it can be, and always with the text and a first index's worth of words.
  let heap = new ArrayBuffer(heapSize(Math.min(worst, Math.max(CAP, start + DIRECT + (16 << BITS)))));
  let bytes = Buffer.from(heap);
  let n = 0;
  while (n < size) {
    const r = fs.readSync(fd, bytes, n, size - n, n);
    if (r <= 0) break;
    n += r;
  }
  fs.closeSync(fd);
  bytes[n] = 32; // new memory is zeroed: the rest of PAD is
  let k = Counter(globalThis, null, heap).run(n, top, start, BITS, heap.byteLength);
  if (k < 0) {
    // Too many different words for the memory: again, with room for the most there can be.
    const more = new ArrayBuffer(heapSize(worst));
    new Uint8Array(more).set(new Uint8Array(heap, 0, n + 1));
    heap = more;
    bytes = Buffer.from(heap);
    k = Counter(globalThis, null, heap).run(n, top, start, BITS, heap.byteLength);
  }
  const i32 = new Int32Array(heap);
  let out = '';
  for (let j = 0; j < k; j++) {
    const e = i32[(top >> 2) + j]; // the word's address: key0, key1, key2, count
    const w = e >> 2;
    let word;
    if (i32[w + 2] < 0) {
      // A long word: key1 is its length, key2 ~offset of its first occurrence.
      const at = ~i32[w + 2];
      word = bytes.latin1Slice(at, at + i32[w + 1]);
    } else {
      // A short word: its keys are its letters, then zeros.
      let len = 0;
      while (len < 12 && bytes[e + len] !== 0) len++;
      word = bytes.latin1Slice(e, e + len);
    }
    out += word + ' ' + i32[w + 3] + '\n';
  }
  return out;
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
for (const name of fs.readdirSync(inDir)) {
  if (!name.endsWith('.in')) continue;
  fs.writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', solve(inDir + '/' + name), 'latin1');
}
