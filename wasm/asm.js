'use strict';
// A small assembler for a subset of the WebAssembly text format, folded form only:
// (op immediates... operands...), (block $l ...), (loop $l ...), (if (result T)? cond (then ...) (else ...)).
// assemble({ globals, funcs }) returns the module's bytes. The module imports its memory as m.mem.

const OP = {
  unreachable: 0x00, nop: 0x01, block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b,
  br: 0x0c, br_if: 0x0d, return: 0x0f, call: 0x10, drop: 0x1a, select: 0x1b,
  'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22, 'global.get': 0x23, 'global.set': 0x24,
  'i32.load': 0x28, 'i64.load': 0x29, 'i32.load8_u': 0x2d, 'i32.store': 0x36, 'i64.store': 0x37, 'i32.store8': 0x3a,
  'memory.size': 0x3f, 'memory.grow': 0x40, 'i32.const': 0x41, 'i64.const': 0x42,
  'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47, 'i32.lt_s': 0x48, 'i32.lt_u': 0x49, 'i32.gt_s': 0x4a,
  'i32.gt_u': 0x4b, 'i32.le_s': 0x4c, 'i32.le_u': 0x4d, 'i32.ge_s': 0x4e, 'i32.ge_u': 0x4f,
  'i64.eqz': 0x50, 'i64.eq': 0x51, 'i64.ne': 0x52, 'i64.lt_s': 0x53, 'i64.lt_u': 0x54, 'i64.gt_s': 0x55,
  'i64.gt_u': 0x56, 'i64.le_s': 0x57, 'i64.le_u': 0x58, 'i64.ge_s': 0x59, 'i64.ge_u': 0x5a,
  'i32.clz': 0x67, 'i32.ctz': 0x68, 'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.and': 0x71,
  'i32.or': 0x72, 'i32.xor': 0x73, 'i32.shl': 0x74, 'i32.shr_s': 0x75, 'i32.shr_u': 0x76, 'i32.rotl': 0x77,
  'i64.clz': 0x79, 'i64.ctz': 0x7a, 'i64.add': 0x7c, 'i64.sub': 0x7d, 'i64.mul': 0x7e, 'i64.and': 0x83,
  'i64.or': 0x84, 'i64.xor': 0x85, 'i64.shl': 0x86, 'i64.shr_s': 0x87, 'i64.shr_u': 0x88, 'i64.rotl': 0x89,
  'memory.copy': -1, 'i32.wrap_i64': 0xa7, 'i64.extend_i32_s': 0xac, 'i64.extend_i32_u': 0xad,
};
const ALIGN = { 'i32.load': 2, 'i64.load': 3, 'i32.load8_u': 0, 'i32.store': 2, 'i64.store': 3, 'i32.store8': 0 };
const TYPE = { i32: 0x7f, i64: 0x7e };

function uleb(n, out) {
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

function sleb(v, out) {
  v = BigInt(v);
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && !(b & 0x40)) || (v === -1n && b & 0x40)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

// Parses S-expressions: lists become arrays, atoms strings. ';;' starts a comment.
function parse(src) {
  const toks = src.replace(/;;[^\n]*/g, ' ').match(/[()]|[^\s()]+/g) || [];
  let p = 0;
  function node() {
    const t = toks[p++];
    if (t !== '(') return t;
    const list = [];
    while (toks[p] !== ')') {
      if (p >= toks.length) throw new Error('unclosed (');
      list.push(node());
    }
    p++;
    return list;
  }
  const all = [];
  while (p < toks.length) all.push(node());
  return all;
}

function assemble(mod) {
  const funcIndex = new Map(mod.funcs.map((f, i) => [f.name, i]));
  const globalIndex = new Map(mod.globals.map((g, i) => [g.name, i]));
  const types = [];
  const typeKey = [];
  function typeOf(f) {
    const key = f.params.map((p) => p[1]).join(',') + '>' + (f.result || '');
    let i = typeKey.indexOf(key);
    if (i < 0) {
      i = typeKey.length;
      typeKey.push(key);
      const t = [0x60];
      uleb(f.params.length, t);
      for (const p of f.params) t.push(TYPE[p[1]]);
      if (f.result) t.push(1, TYPE[f.result]);
      else t.push(0);
      types.push(t);
    }
    return i;
  }

  function body(f) {
    const localIndex = new Map();
    f.params.forEach((p, i) => localIndex.set(p[0], i));
    f.locals.forEach((l, i) => localIndex.set(l[0], f.params.length + i));
    const out = [];
    // Locals, grouped by runs of one type.
    const groups = [];
    for (const l of f.locals) {
      if (groups.length && groups[groups.length - 1][1] === l[1]) groups[groups.length - 1][0]++;
      else groups.push([1, l[1]]);
    }
    uleb(groups.length, out);
    for (const [n, t] of groups) uleb(n, out).push(TYPE[t]);
    const labels = [];
    const lookup = (map, name, what) => {
      if (!map.has(name)) throw new Error(`${f.name}: unknown ${what} ${name}`);
      return map.get(name);
    };
    function depth(name) {
      const i = labels.lastIndexOf(name);
      if (i < 0) throw new Error(`${f.name}: unknown label ${name}`);
      return labels.length - 1 - i;
    }
    function blockType(rest) {
      if (Array.isArray(rest[0]) && rest[0][0] === 'result') return [TYPE[rest.shift()[1]]];
      return [0x40];
    }
    function emit(n) {
      if (!Array.isArray(n)) n = [n];
      const op = n[0];
      const rest = n.slice(1);
      if (op === 'block' || op === 'loop') {
        const label = typeof rest[0] === 'string' && rest[0][0] === '$' ? rest.shift() : null;
        out.push(OP[op], ...blockType(rest));
        labels.push(label);
        rest.forEach(emit);
        labels.pop();
        out.push(OP.end);
        return;
      }
      if (op === 'if') {
        const label = typeof rest[0] === 'string' && rest[0][0] === '$' ? rest.shift() : null;
        const bt = blockType(rest);
        const thenPart = rest.find((x) => Array.isArray(x) && x[0] === 'then');
        const elsePart = rest.find((x) => Array.isArray(x) && x[0] === 'else');
        rest.filter((x) => x !== thenPart && x !== elsePart).forEach(emit);
        out.push(OP.if, ...bt);
        labels.push(label);
        thenPart.slice(1).forEach(emit);
        if (elsePart) {
          out.push(OP.else);
          elsePart.slice(1).forEach(emit);
        }
        labels.pop();
        out.push(OP.end);
        return;
      }
      if (!(op in OP)) throw new Error(`${f.name}: unknown op ${op}`);
      // Immediates, then the operands, then the op.
      const imm = [];
      if (op === 'local.get' || op === 'local.set' || op === 'local.tee') uleb(lookup(localIndex, rest.shift(), 'local'), imm);
      else if (op === 'global.get' || op === 'global.set') uleb(lookup(globalIndex, rest.shift(), 'global'), imm);
      else if (op === 'call') uleb(lookup(funcIndex, rest.shift(), 'function'), imm);
      else if (op === 'br' || op === 'br_if') uleb(depth(rest.shift()), imm);
      else if (op === 'i32.const') sleb(BigInt.asIntN(32, BigInt(rest.shift())), imm);
      else if (op === 'i64.const') sleb(BigInt.asIntN(64, BigInt(rest.shift())), imm);
      else if (op === 'memory.size' || op === 'memory.grow') imm.push(0);
      else if (op === 'memory.copy') {
        rest.forEach(emit);
        out.push(0xfc, 10, 0, 0);
        return;
      }
      else if (op in ALIGN) {
        let offset = 0;
        if (typeof rest[0] === 'string' && rest[0].startsWith('offset=')) offset = Number(rest.shift().slice(7));
        uleb(ALIGN[op], imm);
        uleb(offset, imm);
      }
      rest.forEach(emit);
      out.push(OP[op], ...imm);
    }
    parse(f.body).forEach(emit);
    out.push(OP.end);
    return out;
  }

  const section = (id, content, out) => {
    out.push(id);
    uleb(content.length, out);
    for (const b of content) out.push(b);
  };
  const name = (s, out) => {
    uleb(s.length, out);
    for (const c of s) out.push(c.charCodeAt(0));
  };
  const funcTypes = mod.funcs.map(typeOf);
  const bytes = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const typeSec = uleb(types.length, []);
  for (const t of types) typeSec.push(...t);
  section(1, typeSec, bytes);
  const importSec = uleb(1, []);
  name('m', importSec);
  name('mem', importSec);
  importSec.push(0x02, 0x00, 0x00); // a memory of at least 0 pages
  section(2, importSec, bytes);
  const funcSec = uleb(funcTypes.length, []);
  for (const t of funcTypes) uleb(t, funcSec);
  section(3, funcSec, bytes);
  const globSec = uleb(mod.globals.length, []);
  for (const g of mod.globals) {
    globSec.push(TYPE[g.type], 1, g.type === 'i32' ? OP['i32.const'] : OP['i64.const'], 0, OP.end);
  }
  section(6, globSec, bytes);
  const exported = mod.funcs.filter((f) => f.export);
  const expSec = uleb(exported.length, []);
  for (const f of exported) {
    name(f.export, expSec);
    expSec.push(0x00);
    uleb(funcIndex.get(f.name), expSec);
  }
  section(7, expSec, bytes);
  const codeSec = uleb(mod.funcs.length, []);
  for (const f of mod.funcs) {
    const b = body(f);
    uleb(b.length, codeSec);
    for (const x of b) codeSec.push(x);
  }
  section(10, codeSec, bytes);
  return Uint8Array.from(bytes);
}

// A function from a header 'name(p1 i32, p2 i64) -> i32', a locals list 'a i32, b i64' and a body.
function fn(header, locals, src, exportAs) {
  const m = header.match(/^\s*(\$\w+)\s*\(([^)]*)\)\s*(?:->\s*(\w+))?\s*$/);
  if (!m) throw new Error('bad header ' + header);
  const pairs = (s) => s.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [n, t] = x.split(/\s+/);
    return ['$' + n, t];
  });
  return { name: m[1], params: pairs(m[2]), result: m[3] || null, locals: pairs(locals), body: src, export: exportAs };
}

module.exports = { assemble, fn, parse };
