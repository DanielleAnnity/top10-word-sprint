'use strict';
// The counting module, in the WebAssembly text format (folded), assembled by asm.js.
//
// Memory, laid out by the caller: the text at 0, then a space, then zeros (room for 8-byte
// reads); the top-ten list at top; the words from ent (24 bytes each: key0 i64, key1 i64,
// count i32, len i32), with room for 3/4 of the index's slots; then the index: one i32 per
// slot, the address of its word or 0. When the words fill their room, both move to new memory
// past the old, twice as big. A word of up to 15 letters is its own key: its two 8-byte chunks,
// zero past its end. A longer word's key is a hash of all its letters and ~offset of its first
// occurrence (negative, where a short word's key1 never is), and len its length.
const { fn } = require('./asm.js');

const M = '0x4040404040404040'; // bit 6 of every byte: set in each letter, clear in whitespace
const C1 = '0x9E3779B97F4A7C15';
const C2 = '0xC2B2AE3D27D4EB4F';

const globals = ['$ent', '$end', '$lim', '$idx', '$maskb', '$free'].map((name) => ({ name, type: 'i32' }));
globals.push({ name: '$shift', type: 'i64' });

// The bytes of y before its first whitespace byte, where t marks its whitespace bytes (bit 6):
// (t & -t) >> 6 is bit 0 of the first whitespace byte.
const mask = (y, t) => `(i64.and ${y} (i64.sub (i64.shr_u (i64.and ${t} (i64.sub (i64.const 0) ${t})) (i64.const 6)) (i64.const 1)))`;

// Looks for the word in the index from slot offset $off: a match is counted and the count goes
// on to the next word; an empty slot leaves the block $new with $off at it.
const probe = (match) => `
  (block $new
    (local.set $e (i32.load (i32.add (local.get $idx) (local.get $off))))
    (br_if $new (i32.eqz (local.get $e)))
    ${match}
    (loop $next
      (local.set $off (i32.and (i32.add (local.get $off) (i32.const 4)) (local.get $maskb)))
      (local.set $e (i32.load (i32.add (local.get $idx) (local.get $off))))
      (br_if $new (i32.eqz (local.get $e)))
      ${match}
      (br $next)))`;
const hit = '(i32.store offset=16 (local.get $e) (i32.add (i32.load offset=16 (local.get $e)) (i32.const 1))) (br $word)';
const reload = `
  (local.set $idx (global.get $idx))
  (local.set $maskb (global.get $maskb))
  (local.set $end (global.get $end))
  (local.set $lim (global.get $lim))
  (local.set $shift (global.get $shift))`;

// Counts the words of the text [0, n).
const count = fn('$count(n i32)', `i i32, z i32, off i32, e i32, idx i32, maskb i32, end i32, lim i32,
  x i64, t i64, k1 i64, shift i64`, `
  ${reload}
  (block $done
    (loop $word
      (if (i32.le_u (i32.load8_u (local.get $i)) (i32.const 32))
        (then
          ;; more whitespace, or the end of the text: skip bytes 1 to 32 (a 0 follows the text)
          (loop $space
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br_if $space (i32.lt_u (i32.sub (i32.load8_u (local.get $i)) (i32.const 1)) (i32.const 32))))
          (br_if $done (i32.ge_u (local.get $i) (local.get $n)))))
      (block $insert
        (local.set $x (i64.load (local.get $i)))
        (local.set $t (i64.and (i64.xor (local.get $x) (i64.const -1)) (i64.const ${M})))
        (local.set $z (i32.wrap_i64 (i64.ctz (local.get $t))))
        (if (i32.lt_u (local.get $z) (i32.const 64))
          (then
            ;; up to 7 letters: the key is x and 0
            (local.set $x ${mask('(local.get $x)', '(local.get $t)')})
            (local.set $i (i32.add (local.get $i) (i32.add (i32.shr_u (local.get $z) (i32.const 3)) (i32.const 1))))
            (local.set $off (i32.shl (i32.wrap_i64 (i64.shr_u (i64.mul (local.get $x) (i64.const ${C1})) (local.get $shift))) (i32.const 2)))
            ${probe(`(if (i64.eq (i64.load (local.get $e)) (local.get $x))
              (then (if (i64.eqz (i64.load offset=8 (local.get $e))) (then ${hit}))))`)}
            (local.set $k1 (i64.const 0))
            (br $insert)))
        ;; 8 letters or more: the second chunk
        (local.set $k1 (i64.load offset=8 (local.get $i)))
        (local.set $t (i64.and (i64.xor (local.get $k1) (i64.const -1)) (i64.const ${M})))
        (local.set $z (i32.wrap_i64 (i64.ctz (local.get $t))))
        (if (i32.ge_u (local.get $z) (i32.const 64))
          (then
            ;; 16 letters or more
            (global.set $end (local.get $end))
            (local.set $i (call $long (local.get $i) (local.get $x) (local.get $k1)))
            (local.set $end (global.get $end))
            (if (i32.eq (local.get $end) (local.get $lim))
              (then (call $grow) ${reload}))
            (br $word)))
        (local.set $k1 ${mask('(local.get $k1)', '(local.get $t)')})
        (local.set $i (i32.add (local.get $i) (i32.add (i32.shr_u (local.get $z) (i32.const 3)) (i32.const 9))))
        (local.set $off (i32.shl (i32.wrap_i64 (i64.shr_u
          (i64.mul (i64.xor (local.get $x) (i64.mul (local.get $k1) (i64.const ${C2}))) (i64.const ${C1}))
          (local.get $shift))) (i32.const 2)))
        ${probe(`(if (i64.eq (i64.load (local.get $e)) (local.get $x))
              (then (if (i64.eq (i64.load offset=8 (local.get $e)) (local.get $k1)) (then ${hit}))))`)})
      ;; a new word, keys x and k1, at slot off
      (i32.store (i32.add (local.get $idx) (local.get $off)) (local.get $end))
      (i64.store (local.get $end) (local.get $x))
      (i64.store offset=8 (local.get $end) (local.get $k1))
      (i32.store offset=16 (local.get $end) (i32.const 1))
      (local.set $end (i32.add (local.get $end) (i32.const 24)))
      (if (i32.eq (local.get $end) (local.get $lim))
        (then (global.set $end (local.get $end)) (call $grow) ${reload}))
      (br $word)))
  (global.set $end (local.get $end))
`);

// A word of 16 letters or more at s, whose first chunks are x and x1: counts it and returns
// the offset just past the whitespace byte after it.
const long = fn('$long(s i32, x i64, x1 i64) -> i32', `j i32, len i32, off i32, e i32, p i32, q i32,
  left i32, h i64, y i64, t i64`, `
  (local.set $h (i64.xor (i64.mul (local.get $x) (i64.const ${C1})) (local.get $x1)))
  (local.set $j (i32.add (local.get $s) (i32.const 16)))
  (block $last
    (loop $chunks
      (local.set $y (i64.load (local.get $j)))
      (local.set $t (i64.and (i64.xor (local.get $y) (i64.const -1)) (i64.const ${M})))
      (br_if $last (i32.lt_u (i32.wrap_i64 (i64.ctz (local.get $t))) (i32.const 64)))
      (local.set $h (i64.mul (i64.xor (local.get $h) (local.get $y)) (i64.const ${C2})))
      (local.set $j (i32.add (local.get $j) (i32.const 8)))
      (br $chunks)))
  (local.set $h (i64.mul (i64.xor (local.get $h) ${mask('(local.get $y)', '(local.get $t)')}) (i64.const ${C2})))
  (local.set $j (i32.add (local.get $j) (i32.wrap_i64 (i64.shr_u (i64.ctz (local.get $t)) (i64.const 3)))))
  (local.set $len (i32.sub (local.get $j) (local.get $s)))
  (local.set $h (i64.mul (i64.xor (i64.xor (local.get $h) (i64.shr_u (local.get $h) (i64.const 29)))
    (i64.extend_i32_u (local.get $len))) (i64.const ${C1})))
  (local.set $off (i32.shl (i32.wrap_i64 (i64.shr_u (local.get $h) (global.get $shift))) (i32.const 2)))
  (loop $probe
    (local.set $e (i32.load (i32.add (global.get $idx) (local.get $off))))
    (if (i32.eqz (local.get $e))
      (then
        (local.set $e (global.get $end))
        (i32.store (i32.add (global.get $idx) (local.get $off)) (local.get $e))
        (i64.store (local.get $e) (local.get $h))
        (i64.store offset=8 (local.get $e) (i64.extend_i32_s (i32.xor (local.get $s) (i32.const -1))))
        (i32.store offset=16 (local.get $e) (i32.const 1))
        (i32.store offset=20 (local.get $e) (local.get $len))
        (global.set $end (i32.add (local.get $e) (i32.const 24)))
        (return (i32.add (local.get $j) (i32.const 1)))))
    (if (i64.eq (i64.load (local.get $e)) (local.get $h))
      (then
        (local.set $y (i64.load offset=8 (local.get $e)))
        (if (i32.and (i64.lt_s (local.get $y) (i64.const 0)) (i32.eq (i32.load offset=20 (local.get $e)) (local.get $len)))
          (then
            ;; compare with the first occurrence at ~y, 8 bytes at a time
            (local.set $p (i32.xor (i32.wrap_i64 (local.get $y)) (i32.const -1)))
            (local.set $q (local.get $s))
            (local.set $left (local.get $len))
            (block $differ
              (loop $cmp
                (if (i32.ge_u (local.get $left) (i32.const 8))
                  (then
                    (br_if $differ (i64.ne (i64.load (local.get $p)) (i64.load (local.get $q))))
                    (local.set $p (i32.add (local.get $p) (i32.const 8)))
                    (local.set $q (i32.add (local.get $q) (i32.const 8)))
                    (local.set $left (i32.sub (local.get $left) (i32.const 8)))
                    (br $cmp))))
              ;; the last 0 to 7 bytes
              (br_if $differ (i32.eqz (i64.eqz (i64.and (i64.xor (i64.load (local.get $p)) (i64.load (local.get $q)))
                (i64.sub (i64.shl (i64.const 1) (i64.extend_i32_u (i32.shl (local.get $left) (i32.const 3)))) (i64.const 1))))))
              (i32.store offset=16 (local.get $e) (i32.add (i32.load offset=16 (local.get $e)) (i32.const 1)))
              (return (i32.add (local.get $j) (i32.const 1))))))))
    (local.set $off (i32.and (i32.add (local.get $off) (i32.const 4)) (global.get $maskb)))
    (br $probe))
  (unreachable)
`);

// Twice the index and twice the room for words, in new memory past the old: the words are
// copied there and put in the new index.
const grow = fn('$grow()', `size i32, used i32, ent i32, idx i32, maskb i32, e i32, end i32, off i32, need i32,
  k1 i64, shift i64`, `
  (local.set $size (i32.shl (i32.add (global.get $maskb) (i32.const 1)) (i32.const 1)))
  (local.set $used (i32.sub (global.get $end) (global.get $ent)))
  (local.set $ent (global.get $free))
  (local.set $idx (i32.add (local.get $ent) (i32.mul (i32.shr_u (local.get $size) (i32.const 2)) (i32.const 18))))
  (global.set $free (i32.add (local.get $idx) (local.get $size)))
  (local.set $need (i32.sub (i32.shr_u (i32.add (global.get $free) (i32.const 65535)) (i32.const 16)) (memory.size)))
  (if (i32.gt_s (local.get $need) (i32.const 0))
    (then (drop (memory.grow (local.get $need)))))
  (memory.copy (local.get $ent) (global.get $ent) (local.get $used))
  (local.set $end (i32.add (local.get $ent) (local.get $used)))
  (local.set $maskb (i32.sub (local.get $size) (i32.const 1)))
  (local.set $shift (i64.sub (global.get $shift) (i64.const 1)))
  (local.set $e (local.get $ent))
  (block $done
    (loop $each
      (br_if $done (i32.ge_u (local.get $e) (local.get $end)))
      (local.set $k1 (i64.load offset=8 (local.get $e)))
      (local.set $off (i32.shl (i32.wrap_i64 (i64.shr_u
        (if (result i64) (i64.lt_s (local.get $k1) (i64.const 0))
          (then (i64.load (local.get $e)))
          (else (i64.mul (i64.xor (i64.load (local.get $e)) (i64.mul (local.get $k1) (i64.const ${C2}))) (i64.const ${C1}))))
        (local.get $shift))) (i32.const 2)))
      (loop $probe
        (if (i32.load (i32.add (local.get $idx) (local.get $off)))
          (then
            (local.set $off (i32.and (i32.add (local.get $off) (i32.const 4)) (local.get $maskb)))
            (br $probe))))
      (i32.store (i32.add (local.get $idx) (local.get $off)) (local.get $e))
      (local.set $e (i32.add (local.get $e) (i32.const 24)))
      (br $each)))
  (global.set $ent (local.get $ent))
  (global.set $end (local.get $end))
  (global.set $lim (local.get $idx))
  (global.set $idx (local.get $idx))
  (global.set $maskb (local.get $maskb))
  (global.set $shift (local.get $shift))
`);

// Chunk j (8 bytes) of the word at e, zero past its end.
const chunk = fn('$chunk(e i32, j i32) -> i64', `k1 i64, y i64, at i32, len i32`, `
  (local.set $k1 (i64.load offset=8 (local.get $e)))
  (if (i64.ge_s (local.get $k1) (i64.const 0))
    (then
      (if (i32.eqz (local.get $j)) (then (return (i64.load (local.get $e)))))
      (if (i32.eq (local.get $j) (i32.const 1)) (then (return (local.get $k1))))
      (return (i64.const 0))))
  (local.set $at (i32.shl (local.get $j) (i32.const 3)))
  (local.set $len (i32.load offset=20 (local.get $e)))
  (if (i32.ge_u (local.get $at) (local.get $len)) (then (return (i64.const 0))))
  (local.set $len (i32.sub (local.get $len) (local.get $at)))
  (local.set $y (i64.load (i32.add (i32.xor (i32.wrap_i64 (local.get $k1)) (i32.const -1)) (local.get $at))))
  (if (i32.ge_u (local.get $len) (i32.const 8)) (then (return (local.get $y))))
  (i64.and (local.get $y) (i64.sub (i64.shl (i64.const 1) (i64.extend_i32_u (i32.shl (local.get $len) (i32.const 3)))) (i64.const 1)))
`);

// 1 when word a ranks before word b: a higher count, or an equal count and first in byte order.
const before = fn('$before(a i32, b i32) -> i32', `ca i32, cb i32, j i32, x i64, y i64, s i64`, `
  (local.set $ca (i32.load offset=16 (local.get $a)))
  (local.set $cb (i32.load offset=16 (local.get $b)))
  (if (i32.ne (local.get $ca) (local.get $cb)) (then (return (i32.gt_u (local.get $ca) (local.get $cb)))))
  (loop $chunks
    (local.set $x (call $chunk (local.get $a) (local.get $j)))
    (local.set $y (call $chunk (local.get $b) (local.get $j)))
    (if (i64.ne (local.get $x) (local.get $y))
      (then
        ;; the first byte that differs decides
        (local.set $s (i64.and (i64.ctz (i64.xor (local.get $x) (local.get $y))) (i64.const 56)))
        (return (i64.lt_u (i64.and (i64.shr_u (local.get $x) (local.get $s)) (i64.const 255))
          (i64.and (i64.shr_u (local.get $y) (local.get $s)) (i64.const 255))))))
    ;; equal so far: the words end here unless the chunk is full
    (if (i64.eqz (i64.shr_u (local.get $x) (i64.const 56))) (then (return (i32.const 0))))
    (local.set $j (i32.add (local.get $j) (i32.const 1)))
    (br $chunks))
  (unreachable)
`);

// The best ten words, sorted, as addresses at top; returns how many.
const pick = fn('$pick(top i32) -> i32', `e i32, end i32, k i32, min i32, c i32, j i32, p i32`, `
  (local.set $e (global.get $ent))
  (local.set $end (global.get $end))
  (local.set $min (i32.const 1))
  (block $done
    (loop $each
      (br_if $done (i32.ge_u (local.get $e) (local.get $end)))
      (local.set $c (i32.load offset=16 (local.get $e)))
      (block $next
        (br_if $next (i32.lt_u (local.get $c) (local.get $min)))
        (if (i32.lt_u (local.get $k) (i32.const 10))
          (then
            (local.set $j (local.get $k))
            (local.set $k (i32.add (local.get $k) (i32.const 1))))
          (else
            (br_if $next (i32.eqz (call $before (local.get $e) (i32.load offset=36 (local.get $top)))))
            (local.set $j (i32.const 9))))
        (block $placed
          (loop $down
            (br_if $placed (i32.eqz (local.get $j)))
            (local.set $p (i32.load (i32.add (local.get $top) (i32.shl (i32.sub (local.get $j) (i32.const 1)) (i32.const 2)))))
            (br_if $placed (i32.eqz (call $before (local.get $e) (local.get $p))))
            (i32.store (i32.add (local.get $top) (i32.shl (local.get $j) (i32.const 2))) (local.get $p))
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $down)))
        (i32.store (i32.add (local.get $top) (i32.shl (local.get $j) (i32.const 2))) (local.get $e))
        (if (i32.eq (local.get $k) (i32.const 10))
          (then (local.set $min (i32.load offset=16 (i32.load offset=36 (local.get $top)))))))
      (local.set $e (i32.add (local.get $e) (i32.const 24)))
      (br $each)))
  (local.get $k)
`);

// Counts the text [0, n) and puts the best ten at top. The words start at ent with room for
// 3/4 of 2^bits, then comes the index of 2^bits slots.
const run = fn('$run(n i32, top i32, ent i32, bits i32) -> i32', ``, `
  (global.set $ent (local.get $ent))
  (global.set $end (local.get $ent))
  (global.set $lim (i32.add (local.get $ent) (i32.mul (i32.shl (i32.const 1) (local.get $bits)) (i32.const 18))))
  (global.set $idx (global.get $lim))
  (global.set $maskb (i32.sub (i32.shl (i32.const 4) (local.get $bits)) (i32.const 1)))
  (global.set $shift (i64.extend_i32_u (i32.sub (i32.const 64) (local.get $bits))))
  (global.set $free (i32.add (global.get $idx) (i32.shl (i32.const 4) (local.get $bits))))
  (call $count (local.get $n))
  (call $pick (local.get $top))
`, 'run');

module.exports = { globals, funcs: [run, count, long, grow, chunk, before, pick] };
