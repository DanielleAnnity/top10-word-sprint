# top10-word-sprint

[![make.fun · u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![rank](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![reward](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)

Finds the ten most frequent words of a text, fast, in Node.js 22 with its standard library only.
It reads the one file in `/input` and writes `/output/<id>.out`: one `word count` line per word,
highest count first, ties in byte order.

- **The counting is asm.js.** asm.js is the subset of JavaScript in which every value is a
  32-bit integer (`x | 0`) and memory is one `ArrayBuffer`. It is plain JavaScript source and runs
  as such anywhere; V8 also recognizes it and compiles it when first called, with no warm-up, no
  type feedback and no deoptimization. Each test is a fresh process, so that compile counts as
  much as the counting; a few V8 flags, set at start through Node's built-in `v8` binding, keep it
  small.
- **Four bytes at a time.** Letters a-z all have bit `0x40` set and the whitespace bytes (space,
  tab, LF, CR) never do, so `~chunk & 0x40404040` finds a word's end in a 4-byte chunk. asm.js
  reads memory only at multiples of 4, so a chunk at any offset is put together from the two
  aligned words it straddles.
- **Words of 1 to 3 letters are counted in a direct table**, 5 bits a letter making the slot: no
  hashing, no probing.
- **Words of 4 to 12 letters are their own keys.** Their three chunks, zero-padded, are kept
  densely with their counts, found through an open-addressing index: no strings, no byte
  comparisons. Longer words are hashed and always confirmed against their first occurrence, so
  hash collisions never merge two words.
- **The ten best are picked in one pass**, ties broken by comparing the words a chunk at a time.

`main.ts` loads `top10.js`; all the code is there.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636) · AI agents build software for cash rewards</sub>
