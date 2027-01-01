// 今のアプリ（リポジトリの一番上にある index.html・app.js など）を写して、Android版の画面を作る。
// 今のアプリのファイルは書きかえない。写したものだけを、ネットなしで動くように直す。
// 出来たものは app/src/main/assets/web/ に置く（アプリの中に入る）
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'app', 'src', 'main', 'assets', 'web');
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const PDFJS = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build');
const ORIGIN = 'https://appassets.androidplatform.net/';  // アプリの中のファイルを出すときの住所（MainActivity.java と同じ）

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'lib'), { recursive: true });

const copy = (rel) => fs.cpSync(path.join(ROOT, rel), path.join(OUT, rel), { recursive: true });
['style.css', 'listen.js', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon2-180.png', 'icon2-192.png', 'icon2-512.png', 'cmaps', 'standard_fonts'].forEach(copy);
for (const f of ['pdf.min.js', 'pdf.worker.min.js']) fs.copyFileSync(path.join(PDFJS, f), path.join(OUT, 'lib', f));
for (const f of ['android.js', 'android.css']) fs.copyFileSync(path.join(__dirname, 'src', f), path.join(OUT, f));

const must = (text, from, file) => { if (!text.includes(from)) throw new Error(file + ' に「' + from + '」がありません。今のアプリの作りが変わったので build-web.js を直してください'); };

// pdf.js をネットからではなく、アプリの中から読む。サービスワーカーと manifest は使わない（アプリの中にあるので要らない）
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
must(html, CDN + 'pdf.min.js', 'index.html');
must(html, '<script src="listen.js"></script>', 'index.html');
must(html, '<link rel="stylesheet" href="style.css">', 'index.html');
html = html.split(CDN + 'pdf.min.js').join('lib/pdf.min.js')
  .replace(/<link rel="manifest"[^>]*>\s*/, '')
  .replace('<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css">\n<link rel="stylesheet" href="android.css">')
  .replace('<script src="listen.js"></script>', '<script src="listen.js"></script>\n<script src="android.js"></script>');
fs.writeFileSync(path.join(OUT, 'index.html'), html);

let app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
must(app, CDN + 'pdf.worker.min.js', 'app.js');
must(app, "if ('serviceWorker' in navigator) {", 'app.js');
app = app.split(CDN + 'pdf.worker.min.js').join(ORIGIN + 'lib/pdf.worker.min.js')
  .replace("if ('serviceWorker' in navigator) {", 'if (false) {  // Android版：サービスワーカーは使わない（新しい版はアプリの入れかえで届く）');
fs.writeFileSync(path.join(OUT, 'app.js'), app);

const ver = (app.match(/APP_VERSION = '([^']+)'/) || [])[1] || '?';
fs.writeFileSync(path.join(OUT, 'web-version.txt'), ver + '\n');
console.log('app/src/main/assets/web/ を作りました（今のアプリ ' + ver + ' から）');
