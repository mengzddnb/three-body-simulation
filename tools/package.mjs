#!/usr/bin/env node
/* Minimal, dependency-free ZIP writer for the delivery package.
 * Usage: node three-body-browser/tools/package.mjs
 * Produces H:/rm_codex/三体浏览器版-v4.zip with correct UTF-8 entry names
 * (general-purpose bit 11) so Windows Explorer shows the Chinese paths. */
import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';

const ROOT = 'H:/rm_codex';
const SRC = path.join(ROOT, 'three-body-browser');
const OUT = path.join(ROOT, '三体浏览器版-v4.zip');

const SKIP_DIRS = new Set(['test-results', 'node_modules', '.git']);
const SKIP_FILES = new Set(['probe-pn.cjs', 'probe-precession.cjs', 'probe-momentum.cjs', 'diag-orbit.cjs', 'diag-rk4.cjs', 'momentum-baseline.cjs']);

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c; }
  return table;
})();
const crc32 = buffer => { let c = -1; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };

const entries = [];
async function walk(dir, prefix) {
  for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) { if (SKIP_DIRS.has(item.name)) continue; await walk(full, prefix + item.name + '/'); }
    else { if (SKIP_FILES.has(item.name)) continue; entries.push({ name: prefix + item.name, data: await readFile(full) }); }
  }
}
await walk(SRC, '三体浏览器版-源码/');
entries.unshift({ name: '三体模拟.html', data: await readFile(path.join(ROOT, '三体模拟.html')) });
for (const file of ['预览.png', '添加恒星预览.png', '上帝之手预览.png', '广义相对论预览.png']) {
  try { entries.push({ name: '预览图/' + file, data: await readFile(path.join(ROOT, file)) }); } catch {}
}

const chunks = [], central = [];
let offset = 0;
const DOS_TIME = 0x6000, DOS_DATE = ((2026 - 1980) << 9) | (10 << 5) | 8;
for (const entry of entries) {
  const name = Buffer.from(entry.name, 'utf8');
  const raw = entry.data, deflated = deflateRawSync(raw, { level: 9 });
  const useDeflate = deflated.length < raw.length;
  const body = useDeflate ? deflated : raw;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(useDeflate ? 8 : 0, 8); local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, body);
  const dir = Buffer.alloc(46);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8);
  dir.writeUInt16LE(useDeflate ? 8 : 0, 10); dir.writeUInt16LE(DOS_TIME, 12); dir.writeUInt16LE(DOS_DATE, 14);
  dir.writeUInt32LE(crc32(raw), 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(raw.length, 24);
  dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(0, 30); dir.writeUInt16LE(0, 34); dir.writeUInt16LE(0, 36);
  dir.writeUInt32LE(0, 38); dir.writeUInt32LE(offset, 42);
  central.push(dir, name);
  offset += local.length + name.length + body.length;
}
const centralBuffer = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(centralBuffer.length, 12); end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...chunks, centralBuffer, end]);
await writeFile(OUT, zip);
console.log('Packaged ' + entries.length + ' files -> ' + OUT + ' (' + zip.length + ' bytes)');
for (const entry of entries) console.log('  ' + entry.name + '  ' + entry.data.length + ' B');
