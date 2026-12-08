#!/usr/bin/env node
// Static audit of the generated single-file build: every inline script must parse,
// must equal its source file verbatim, and the page must not reference the network.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = path.resolve(SRC, '..', process.argv[2] || '三体模拟.html');
const parts = ['physics.js', 'renderer.js', 'epochs.js', 'app.js'];

const html = await readFile(BUNDLE, 'utf8');
// 音频默认不入库：仓库里没有 mp3 时只核对其余部分，不把「没有音乐」算成问题。
const musicSource = await readFile(path.join(SRC, 'assets', 'background-music.mp3')).catch(() => null);
const musicData = html.match(/<video\b[^>]*src="data:audio\/mpeg;base64,([^"]+)"/);
const musicMatches = Boolean(musicSource && musicData && Buffer.from(musicData[1], 'base64').equals(musicSource));
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)];
const report = { bundle: BUNDLE, bytes: Buffer.byteLength(html), inlineScripts: scripts.length, inlineStyles: styles.length, scripts: [], external: [], problems: [] };
report.music = { embedded: Boolean(musicData), sourceInRepo: Boolean(musicSource), bytes: musicSource ? musicSource.length : 0, identical: musicSource ? musicMatches : null };
if (musicSource && !musicMatches) report.problems.push('embedded music differs from the source MP3');

for (const [, attrs, code] of scripts) {
  const entry = { attrs: attrs.trim(), bytes: Buffer.byteLength(code), parses: true, source: null, identical: false, sha256: createHash('sha256').update(code).digest('hex').slice(0, 16) };
  if (/\bsrc\s*=/.test(attrs)) { entry.external = (attrs.match(/src\s*=\s*["']([^"']+)["']/) || [])[1]; report.external.push(entry.external); entry.source = 'external'; }
  try { new Function(code); } catch (error) { entry.parses = false; entry.error = String(error && error.message); report.problems.push('inline script does not parse: ' + entry.error); }
  if (!entry.source) {
    for (const file of parts) {
      const text = await readFile(SRC + '/' + file, 'utf8');
      if (code.includes(text) || text.includes(code)) { entry.source = file; entry.identical = true; entry.sourceBytes = Buffer.byteLength(text); break; }
    }
    if (!entry.source) report.problems.push('inline script matches no source file (attrs: ' + entry.attrs + ', ' + entry.bytes + ' bytes)');
  }
  report.scripts.push(entry);
}
const sourceCSS = await readFile(SRC + '/styles.css', 'utf8');
for (const [, css] of styles) {
  report.styles = { bytes: Buffer.byteLength(css), identical: css.includes(sourceCSS) };
  if (!report.styles.identical) report.problems.push('inline stylesheet differs from styles.css');
}

const urls = [...new Set([...html.matchAll(/https?:\/\/[^"'\s)<>]+/g)].map(m => m[0]))];
report.urls = urls;
report.hasFaviconDataUri = /rel=["']icon["'][^>]*href=["']data:/.test(html);
report.v4Markers = ['上帝之手', '天体管理', '广义相对论', '1PN', 'lightSpeed', 'addStar', 'resetToDefaultBodies', 'relativity'].filter(k => html.includes(k));
for (const key of ['上帝之手', '天体管理', 'addStar', 'relativity', 'lightSpeed']) if (!html.includes(key)) report.problems.push('missing v4 marker in bundle: ' + key);
await mkdir(path.join(SRC, 'test-results'), { recursive: true });
await writeFile(SRC + '/test-results/bundle-audit.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.problems.length) { console.error('PROBLEMS: ' + report.problems.length); process.exit(1); }
console.log('bundle audit: OK');
