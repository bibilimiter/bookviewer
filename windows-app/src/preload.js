// 画面が始まる前に動く：起動したときに開く本を決めて、画面（desktop.js）に渡す
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');

// 本のファイルの、start から end までだけを読む（2GB をこえるファイルも、要るところだけ読む）
const BOOK_RE = /\.(pdf|zip|cbz)$/i;
function readRange(p, start, end) {
  if (!BOOK_RE.test(p)) throw new Error('本のファイルではありません');
  const len = Math.max(0, end - start);
  const b = Buffer.allocUnsafe(len);
  const fd = fs.openSync(p, 'r');
  let o = 0;
  try {
    while (o < len) { const n = fs.readSync(fd, b, o, len - o, start + o); if (!n) break; o += n; }
  } finally { fs.closeSync(fd); }
  return b.buffer.slice(b.byteOffset, b.byteOffset + o);
}

// 窓ができた直後の空のページでも動くことがあるので、BookViewer の画面のときだけ受けとる
const isApp = location.href.startsWith('app://bookviewer/');
let launch = isApp ? ipcRenderer.sendSync('bv:launch') : null;  // ダブルクリックで開いた本
if (isApp) try {
  const last = JSON.parse(localStorage.getItem('bv_last') || 'null');
  if (launch) {
    localStorage.removeItem('bv_last');  // 前回の本ではなく、ダブルクリックした本を開く
  } else if (last && typeof last.id === 'string' && last.id.startsWith('file:')) {
    // 前回、本のフォルダの外の本（ダブルクリックで開いたもの）を開いたまま終えた：その本を開きなおす
    launch = ipcRenderer.sendSync('bv:stat', last.id.slice(5));
    localStorage.removeItem('bv_last');
  }
} catch (e) { }

contextBridge.exposeInMainWorld('bvDesktop', {
  launchFile: () => launch,
  readRange,
  info: () => ipcRenderer.sendSync('bv:info'),
  places: () => ipcRenderer.invoke('bv:places'),
  list: (d) => ipcRenderer.invoke('bv:list', d),
  exists: (f) => ipcRenderer.invoke('bv:exists', f),
  showInFolder: (f) => ipcRenderer.send('bv:showInFolder', f),
});
