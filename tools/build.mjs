// Build the offline single-file version using only Node's standard library.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(root, 'styles.css'), 'utf8');
let bundled = html.replace('  <link rel="stylesheet" href="styles.css">', '  <style>\n' + css + '\n  </style>');
// The soundtrack is copyrighted and is not tracked in the repository, so it is an
// optional input: present -> inlined, absent -> the build still succeeds without audio.
let music = null;
try {
  music = await fs.readFile(path.join(root, 'assets', 'background-music.mp3'));
} catch {
  music = null;
}
if (music) {
  bundled = bundled.replace('src="assets/background-music.mp3"', 'src="data:audio/mpeg;base64,' + music.toString('base64') + '"');
} else {
  bundled = bundled.replace(' src="assets/background-music.mp3"', '');
  console.warn('note: assets/background-music.mp3 not found - built without inline music');
}
for (const name of ['physics.js', 'epochs.js', 'renderer.js', 'app.js']) {
  const script = await fs.readFile(path.join(root, name), 'utf8');
  // This legacy snapshot's index.html keeps each tag on its own line: strip the whole line.
  if (bundled.includes('  <script defer src="' + name + '"></script>\r\n')) {
    bundled = bundled.replace('  <script defer src="' + name + '"></script>\r\n', '');
  } else {
    bundled = bundled.replace('  <script defer src="' + name + '"></script>\n', '');
  }
  bundled = bundled.replace('</body>', '  <script>\n' + script.replace(/<\/script/gi, '<\\/script') + '\n  </script>\n</body>');
}
const output = path.resolve(root, '..', '三体模拟.html');
await fs.writeFile(output, bundled, 'utf8');
console.log('Built: ' + output + ' (' + Buffer.byteLength(bundled) + ' bytes)');
