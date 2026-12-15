'use strict';
// Assembles wasm/module.js and writes its bytes, in base64, into top10.js's WASM line.
// usage: node wasm/build.js          (writes)
//        node wasm/build.js --check  (exits 1 unless top10.js holds exactly these bytes)
const fs = require('fs');
const path = require('path');
const { assemble } = require('./asm.js');

const bytes = assemble(require('./module.js'));
new WebAssembly.Module(bytes); // throws unless the module validates
const b64 = Buffer.from(bytes).toString('base64');
const file = path.join(__dirname, '..', 'top10.js');
const src = fs.readFileSync(file, 'utf8');
const line = /^const WASM = '[^']*';$/m;
if (!line.test(src)) throw new Error("top10.js has no line const WASM = '...';");
const want = `const WASM = '${b64}';`;
if (process.argv[2] === '--check') {
  const ok = src.match(line)[0] === want;
  console.log(ok ? `ok: top10.js holds the ${bytes.length} bytes of wasm/module.js` : 'top10.js does not hold the bytes of wasm/module.js: run node wasm/build.js');
  process.exit(ok ? 0 : 1);
}
fs.writeFileSync(file, src.replace(line, () => want));
console.log(`top10.js: ${bytes.length} bytes of WebAssembly from wasm/module.js`);
