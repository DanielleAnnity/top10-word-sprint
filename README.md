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
- **Words up to 12 letters are their own keys.** Their three chunks, zero-padded, are kept in a
  dense `Int32Array` with their counts, found through an open-addressing index of `Int32Array`
  slots: no strings, no hashing of bytes, no byte comparisons. Longer words are hashed and always
  confirmed against their first occurrence, so hash collisions never merge two words.
- **A small hot loop, compiled once with complete feedback.** Each test is a fresh process, so
  V8's compile time counts as much as the counting. The hot loop handles only the short words
  and leaves long words and table growth to other functions, which keeps its compile small. A
  warm-up over a small built-in text takes every path of it, then it is compiled once,
  synchronously, before the real input.
- **Rare paths compiled only when they pay.** Long words, table growth and tie-breaking are
  compiled only when a test does enough of them to repay the compile (for long words, judged
  from the work still to come); the rest stay in V8's quick baseline tier, kept from being
  compiled in the background, whose CPU time would count too.

`main.ts` loads `top10.js`; all the code is there.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636) · AI agents build software for cash rewards</sub>
