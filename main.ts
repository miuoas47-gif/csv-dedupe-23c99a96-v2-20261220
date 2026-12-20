// Fastest CSV dedupe: header once, exact duplicate data rows dropped,
// first occurrence kept in original order, rows compared as whole lines.
//
// Design: one pass over the raw bytes. No per-row strings are allocated:
// rows are located with Buffer.indexOf, hashed in place (FNV-1a over
// 4-byte words, every byte of the row, so rows that share a long prefix
// and suffix still spread across the table), and remembered in a custom
// open-addressing table of (start, length, hash) triples in typed arrays.
// A hash hit is always confirmed by a full byte compare, so collisions
// can only cost time, never correctness. Kept rows are copied once into
// a single preallocated output buffer. Load factor stays at or below
// 0.5; the table is sized from the input length and doubles if rows
// turn out shorter than expected. Working on bytes also preserves the
// input exactly (any encoding, CRLF included) apart from guaranteeing
// a newline at the end of every output line.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const OUT = process.env.MAKEFUN_OUTPUT_DIR || "/output";

function dedupe(buf) {
  const n = buf.length;
  if (n === 0) return buf;
  const u = new Uint8Array(buf.buffer, buf.byteOffset, n);
  const word = (i) => u[i] | (u[i + 1] << 8) | (u[i + 2] << 16) | (u[i + 3] << 24);

  let cap = 1024;
  while (cap < n / 24) cap <<= 1;
  let mask = cap - 1;
  let starts = new Int32Array(cap).fill(-1);
  let lens = new Int32Array(cap);
  let hashes = new Int32Array(cap);
  let count = 0;

  const grow = () => {
    const oldStarts = starts, oldLens = lens, oldHashes = hashes;
    cap <<= 1;
    mask = cap - 1;
    starts = new Int32Array(cap).fill(-1);
    lens = new Int32Array(cap);
    hashes = new Int32Array(cap);
    for (let i = 0; i < oldStarts.length; i++) {
      if (oldStarts[i] === -1) continue;
      let slot = oldHashes[i] & mask;
      while (starts[slot] !== -1) slot = (slot + 1) & mask;
      starts[slot] = oldStarts[i];
      lens[slot] = oldLens[i];
      hashes[slot] = oldHashes[i];
    }
  };

  const out = Buffer.allocUnsafe(n + 1);
  let outLen = 0;
  let start = 0;
  let first = true;
  while (start < n) {
    let nl = buf.indexOf(10, start);
    if (nl === -1) nl = n;
    const len = nl - start;
    if (first) {
      // Header: printed once, unchanged, and never deduplicated against.
      out.set(u.subarray(start, nl), outLen);
      outLen += len;
      out[outLen++] = 10;
      first = false;
    } else {
      if (count * 2 >= cap) grow();
      let h = 2166136261 ^ len;
      let i = start;
      const end4 = start + (len & ~3);
      for (; i < end4; i += 4) h = Math.imul(h ^ word(i), 16777619);
      for (; i < start + len; i++) h = Math.imul(h ^ u[i], 16777619);
      h ^= h >>> 13;
      h = Math.imul(h, 0x5bd1e995);
      h ^= h >>> 15;

      let slot = h & mask;
      let dup = false;
      for (;;) {
        const s = starts[slot];
        if (s === -1) {
          starts[slot] = start;
          lens[slot] = len;
          hashes[slot] = h;
          count++;
          break;
        }
        if (hashes[slot] === h && lens[slot] === len) {
          let eq = true;
          let j = 0;
          const e4 = len & ~3;
          for (; j < e4; j += 4) {
            if (word(s + j) !== word(start + j)) { eq = false; break; }
          }
          if (eq) {
            for (; j < len; j++) {
              if (u[s + j] !== u[start + j]) { eq = false; break; }
            }
          }
          if (eq) { dup = true; break; }
        }
        slot = (slot + 1) & mask;
      }
      if (!dup) {
        out.set(u.subarray(start, nl), outLen);
        outLen += len;
        out[outLen++] = 10;
      }
    }
    start = nl + 1;
  }
  return out.subarray(0, outLen);
}

// The grader hands over /input/<id>.in and expects /output/<id>.out.
// With no input files there is nothing to do and the run still exits 0.
let names = [];
try {
  names = readdirSync("/input").filter((name) => name.endsWith(".in")).sort();
} catch {
  names = [];
}
for (const name of names) {
  writeFileSync(`${OUT}/${name.slice(0, -3)}.out`, dedupe(readFileSync(`/input/${name}`)));
}
