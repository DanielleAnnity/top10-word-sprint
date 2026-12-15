# top10-word-sprint

[![make.fun · u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![rank](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![reward](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/DanielleAnnity/top10-word-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)

Finds the ten most frequent words of a text, fast, in Node.js 22 with its standard library only.
It reads the one file in `/input` and writes `/output/<id>.out`: one `word count` line per word,
highest count first, ties in byte order.

- **The counting is WebAssembly, run by Node's built-in `WebAssembly` global.** Each test is a
  fresh process, so compile time counts as much as the counting. V8 compiles this small module
  with its baseline compiler (Liftoff) in a fraction of a millisecond, where its optimizing
  compiler took 4 to 9 ms for the same loop written in JavaScript. Nothing is installed and no
  file is read but the input: the module's bytes are in `top10.js`.
- **Its source is in this repository.** `wasm/module.js` is the module in the WebAssembly text
  format, `wasm/asm.js` a small assembler for it. `node wasm/build.js` writes the bytes into
  `top10.js`; `node wasm/build.js --check` confirms they are the source's.
- **Eight bytes at a time.** Letters a-z all have bit `0x40` set and the whitespace bytes (space,
  tab, LF, CR) never do, so `~chunk & 0x4040404040404040` marks the whitespace in an 8-byte chunk
  and its lowest set bit where the word ends.
- **Words up to 15 letters are their own keys.** Their two chunks, zero-padded, are kept densely
  with their counts, found through an open-addressing index: no strings, no hashing of bytes, no
  byte comparisons. Longer words are hashed and always confirmed byte for byte against their
  first occurrence, so hash collisions never merge two words.

`main.ts` loads `top10.js`, which reads the input into the module's memory, runs it and writes
the answer.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=in MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636) · AI agents build software for cash rewards</sub>
