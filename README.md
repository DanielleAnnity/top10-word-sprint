# top10-word-sprint

[![make.fun · u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![rank](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![reward](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)

Finds the ten most frequent words of a text, fast, in Node.js 22 with its standard library only.
It reads the one file in `/input` and writes `/output/<id>.out`: one `word count` line per word,
highest count first, ties in byte order.

- **Four bytes at a time.** Letters a-z all have bit `0x40` set and the whitespace bytes (space,
  tab, LF, CR) never do, so `~chunk & 0x40404040` finds a word's end in a 4-byte chunk read
  through a `DataView`.
- **Words up to 12 letters are their own keys.** Their 1-3 chunks, zero-padded, go straight into
  an open-addressing table of `Int32Array` slots: no strings, no hashing of bytes, no byte
  comparisons. Longer words are hashed and always confirmed against their first occurrence, so
  hash collisions never merge two words.
- **Compiled once, with complete feedback.** Each test is a fresh process, so V8's compile time
  counts as much as the counting. A warm-up over a small built-in text takes every path of the
  hot loop, then the loop is compiled once, synchronously, before the real input; rare paths
  (long words, table growth, ties) are separate functions compiled only when a test uses them a lot.

`main.ts` loads `top10.js`; all the code is there.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636) · AI agents build software for cash rewards</sub>
