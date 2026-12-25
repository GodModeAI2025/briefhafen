// Puts everything into the one index.html. --check compares without writing, --test builds to /tmp with the hook for tests/ui.mjs.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { picture, paper } from './demo-files.mjs';

process.chdir(import.meta.dirname + '/..');
const read = (path) => readFileSync(path, 'utf8');
const sha = (data, as) => createHash('sha256').update(data).digest(as);
const TEST = process.argv.includes('--test');

const ICONS = `archive arrow-left arrow-up-down ban bell bold calendar-days check chevron-down chevron-left chevron-right circle circle-alert circle-check circle-help circle-x clock clock-arrow-up cloud-off code copy download ellipsis eraser external-link eye eye-off file
  list-checks notebook sticky-note cloud-upload
  file-archive file-image file-text flag tag folder folder-input folder-open forward image image-off inbox italic keyboard link list list-ordered log-in mail mail-open
  lock mail-check map-pin menu paperclip pen-line plus printer refresh-cw repeat reply reply-all search send server settings shield-alert text-quote trash-2 triangle-alert underline undo-2 user users video x`.split(/\s+/);
const shape = (name) => read(`node_modules/lucide-static/icons/${name}.svg`).replace(/<!--.*?-->/s, '').replace(/^\s*<svg[^>]*>|<\/svg>\s*$/g, '').replace(/\s*\n\s*/g, ' ').trim();
const used = new Set();
const assets = {
  name: 'assets',
  setup(b) {
    b.onResolve({ filter: /^briefhafen:assets$/ }, () => ({ path: 'assets', namespace: 'briefhafen' }));
    b.onLoad({ filter: /.*/, namespace: 'briefhafen' }, () => ({
      contents: Object.entries({
        shapes: Object.fromEntries(ICONS.map((n) => [n, shape(n)])),
        picture: picture().toString('base64'),
        paper: paper().toString('base64'),
      }).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};`).join('\n'),
    }));
    // A missing drawing would show up as the word "undefined" on a button.
    b.onLoad({ filter: /\/src\/.*\.js$/ }, ({ path }) => {
      for (const [, a, c] of read(path).matchAll(/\bicon(?:: |\()'([a-z0-9-]+)'|\b(?:iconButton|button)\('[^']*', '([a-z0-9-]+)'/g)) used.add(a || c);
    });
  },
};
const bundle = async (entry, more) => (await build({ entryPoints: [entry], bundle: true, minify: true, write: false, target: 'es2022', charset: 'utf8', legalComments: 'none', logLevel: 'error', ...more })).outputFiles[0].text.trim();

const style = await bundle('src/style.css', { target: 'esnext' });
const script = (await bundle('src/app.js', { format: 'iife', plugins: [assets], define: { TEST: String(TEST) } })).replace(/<(?=\/script|!--)/gi, '\\x3C');
const missing = [...used].filter((n) => !ICONS.includes(n));
if (missing.length) throw Error('Symbole fehlen in der Liste: ' + missing.join(', '));
if (/<\/script|<!--/i.test(script)) throw Error('Im Skript steht noch eine Endmarke.');

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const licences = read('THIRD_PARTY_NOTICES.md');
for (const path of ['dompurify/LICENSE', 'postal-mime/LICENSE.txt', 'lucide-static/LICENSE', 'ical.js/LICENSE', '@noble/hashes/LICENSE', '@noble/ciphers/LICENSE'])
  if (!licences.includes(read('node_modules/' + path).trim())) throw Error('THIRD_PARTY_NOTICES.md passt nicht zu node_modules/' + path);
const parts = {
  CSP: `default-src 'none'; script-src 'sha256-${sha(script, 'base64')}'; style-src 'unsafe-inline'; img-src data: blob: https:; connect-src https://graph.microsoft.com https://login.microsoftonline.com https://outlook.office.com https://outlook.office365.com; frame-src 'self' blob:; form-action 'none'; base-uri 'none'; object-src 'none'`,
  STYLE: style,
  SCRIPT: script,
  ICON: 'data:image/svg+xml;base64,' + Buffer.from(read('src/zeichen.svg')).toString('base64'),
  SIGN: read('src/zeichen.svg').trim(),
  HARBOUR: read('src/hafen.svg').trim(),
  LICENCES: escape(licences.slice(licences.indexOf('## ')).replace(/^## /gm, '').trim()),
};
const html = read('src/shell.html').replace(/%%(\w+)%%/g, (all, key) => {
  if (parts[key] === undefined) throw Error('Unbekannter Platzhalter ' + all);
  return parts[key];
});

const testDir = process.env.BRIEFHAFEN_TEST_DIR || '/tmp/briefhafen';
const target = TEST ? join(testDir, 'index.html') : 'index.html';
if (process.argv.includes('--check')) {
  let old = '';
  try {
    old = read('index.html');
  } catch {}
  if (old !== html) {
    console.error('index.html passt nicht zu den Quellen. Bitte neu bauen: npm run build');
    process.exit(1);
  }
  console.log('index.html passt zu den Quellen.');
} else {
  if (TEST) mkdirSync(testDir, { recursive: true });
  writeFileSync(target, html);
  console.log(`${target} ${Math.round(Buffer.byteLength(html) / 1024)} KB, SHA-256 ${sha(html, 'hex')}`);
}
