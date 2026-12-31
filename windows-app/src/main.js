// BookViewer Windows版：今のアプリの画面を、Windows の窓で単独で動かす（Electron）
// ・選んだ本のフォルダは、毎回の「読みこむ」なしで読める
// ・エクスプローラーで PDF などをダブルクリックすると、その本を開く
'use strict';
const { app, BrowserWindow, protocol, net, session, shell, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');
const rar = require('./rar');
require('./icons');

const BOOK_RE = /\.(pdf|zip|cbz|rar|cbr)$/i;
const WEB = path.join(__dirname, '..', 'web');
const ORIGIN = 'app://bookviewer';
const APP_ID = 'io.github.bibilimiter.bookviewer';
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// 画面の部品は app://bookviewer/ から出す（本物のサイトと同じように、しまっておく所が使える）
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// 起動のしかたから、開く本のファイルを探す（ダブルクリックだと最後にファイルの場所が来る）
function bookFromArgs(argv) {
  for (let i = argv.length - 1; i >= 1; i--) {
    const a = argv[i];
    if (!a || a.startsWith('-') || !BOOK_RE.test(a)) continue;
    try { if (fs.statSync(a).isFile()) return path.resolve(a); } catch (e) { }
  }
  return null;
}

let win = null;
let pending = bookFromArgs(process.argv);  // まだ画面に渡していない本

// 2つめを起動したら（BookViewer を開いたまま別の PDF をダブルクリック）、今の窓でその本を開く
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (e, argv) => {
    const f = bookFromArgs(argv);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (f) { pending = f; win.webContents.reload(); }
  });
  app.whenReady().then(start);
  app.on('will-quit', (e) => {  // RAR からほどいたページを片づけてから終わる
    if (!rar.busy()) return;
    e.preventDefault();
    Promise.race([rar.stop(), new Promise((r) => setTimeout(r, 2000))]).finally(() => app.exit(0));
  });
}

// 窓の大きさと場所を覚えておく
const STATE = path.join(app.getPath('userData'), 'window.json');
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    const ok = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return s.x < a.x + a.width - 50 && s.x + s.width > a.x + 50 && s.y >= a.y - 20 && s.y < a.y + a.height - 50;
    });
    return ok ? s : { width: s.width, height: s.height, max: s.max };
  } catch (e) { return { width: 1200, height: 860 }; }
}
function saveState() {
  if (!win || win.isDestroyed()) return;
  const b = win.getNormalBounds();
  try { fs.writeFileSync(STATE, JSON.stringify({ ...b, max: win.isMaximized() })); } catch (e) { }
}

// ---- Windows に BookViewer を知らせる（管理者の許可は要らない。この PC のこの人だけ） ----
// ・PDF・ZIP・CBZ・RAR・CBR の「プログラムから開く」に BookViewer を出す（いつも使うかは、Windows でえらぶ）
// ・はじめて起動したときに、スタートメニューとデスクトップに BookViewer を置く
// ・exe の場所を移したときは、次の起動で新しい場所に直す
const REG = path.join(app.getPath('userData'), 'registered.json');
function reg(args) {
  return new Promise((ok) => execFile('reg.exe', args, { windowsHide: true }, (err) => ok(!err)));
}
async function registerWindows() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const exe = process.execPath;
  let done = null;
  try { done = JSON.parse(fs.readFileSync(REG, 'utf8')); } catch (e) { }
  if (done && done.exe === exe && done.v === 2) return;
  const C = 'HKCU\\Software\\Classes\\';
  const cmd = '"' + exe + '" "%1"';
  const ok = [];
  ok.push(await reg(['add', C + 'BookViewer.Book', '/ve', '/d', 'BookViewer の本', '/f']));
  ok.push(await reg(['add', C + 'BookViewer.Book\\DefaultIcon', '/ve', '/d', '"' + exe + '",0', '/f']));
  ok.push(await reg(['add', C + 'BookViewer.Book\\shell\\open\\command', '/ve', '/d', cmd, '/f']));
  ok.push(await reg(['add', C + 'Applications\\BookViewer.exe', '/v', 'FriendlyAppName', '/d', 'BookViewer', '/f']));
  ok.push(await reg(['add', C + 'Applications\\BookViewer.exe\\shell\\open\\command', '/ve', '/d', cmd, '/f']));
  for (const ext of ['.pdf', '.zip', '.cbz', '.rar', '.cbr']) {
    ok.push(await reg(['add', C + ext + '\\OpenWithProgids', '/v', 'BookViewer.Book', '/t', 'REG_NONE', '/f']));
    ok.push(await reg(['add', C + 'Applications\\BookViewer.exe\\SupportedTypes', '/v', ext, '/d', '', '/f']));
  }
  // スタートメニューとデスクトップ（はじめてのときだけ置く。消したものは、また置かない。場所を移したときは、あるものだけ直す）
  const links = [
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'BookViewer.lnk'),
    path.join(app.getPath('desktop'), 'BookViewer.lnk'),
  ];
  for (const l of links) {
    const has = fs.existsSync(l);
    if (done && !has) continue;
    try { shell.writeShortcutLink(l, has ? 'replace' : 'create', { target: exe, cwd: path.dirname(exe), icon: exe, iconIndex: 0, appUserModelId: APP_ID, description: 'BookViewer（漫画ZIPと小説PDFを読む）' }); } catch (e) { }
  }
  if (ok.every(Boolean)) { try { fs.writeFileSync(REG, JSON.stringify({ exe, v: 2 })); } catch (e) { } }
}

function start() {
  registerWindows();
  rar.start();
  // 画面の部品を出す
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(WEB, rel));
    if (!file.startsWith(WEB)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });

  // 本のフォルダを読む・ファイル名を変えるのを、毎回たずねずに許す（読むのは自分で選んだフォルダだけ）
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((wc, perm, origin) => (perm === 'fileSystem' || perm === 'fullscreen' || perm === 'clipboard-sanitized-write') && origin.startsWith(ORIGIN));
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['fileSystem', 'fullscreen', 'clipboard-sanitized-write', 'wakeLock', 'screen-wake-lock'].includes(perm)));

  const st = loadState();
  win = new BrowserWindow({
    x: st.x, y: st.y, width: st.width || 1200, height: st.height || 860, minWidth: 360, minHeight: 400,
    title: 'BookViewer', backgroundColor: '#111827', autoHideMenuBar: true, show: false,
    icon: path.join(WEB, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, nodeIntegration: false, spellcheck: false },
  });
  win.setMenu(null);
  if (st.max) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', saveState);

  // PDF の中のリンク（https://…）は、いつものブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  // F12：中のようすを見る画面（調べもの用）
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });

  win.loadURL(ORIGIN + '/index.html');
}

// ---- 画面とのやりとり ----
// 起動したときに開く本（なければ null）。一度渡したら消す
ipcMain.on('bv:launch', (e) => {
  const f = pending; pending = null;
  if (!f) { e.returnValue = null; return; }
  try {
    const s = fs.statSync(f);
    e.returnValue = { path: f, name: path.basename(f), size: s.size, mtime: s.mtimeMs };
  } catch (err) { e.returnValue = null; }
});
// 前に開いた本（本のフォルダの外のもの）がまだあるか
ipcMain.on('bv:stat', (e, f) => {
  try {
    const s = fs.statSync(f);
    e.returnValue = s.isFile() ? { path: f, name: path.basename(f), size: s.size, mtime: s.mtimeMs } : null;
  } catch (err) { e.returnValue = null; }
});
ipcMain.handle('bv:read', async (e, f) => {
  if (!BOOK_RE.test(f)) throw new Error('本のファイルではありません');
  const b = await fs.promises.readFile(f);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});
ipcMain.on('bv:info', (e) => { e.returnValue = { version: app.getVersion(), rarDir: rar.DIR }; });

// ---- 本を選ぶ画面（エクスプローラー風）のための、フォルダの中身とドライブ ----
const SKIP = /^(\$|\.)|^(System Volume Information|desktop\.ini|thumbs\.db|pagefile\.sys|hiberfil\.sys|swapfile\.sys|DumpStack\.log(\.tmp)?)$/i;
ipcMain.handle('bv:places', async () => {
  const p = (n) => { try { return app.getPath(n); } catch (e) { return null; } };
  let drives = [];
  if (process.platform === 'win32') {
    const L = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    const ok = await Promise.all(L.map((l) => fs.promises.access(l + ':\\').then(() => true, () => false)));
    drives = L.filter((l, i) => ok[i]).map((l) => l + ':\\');
  } else drives = ['/'];
  return { sep: path.sep, home: p('home'), desktop: p('desktop'), documents: p('documents'), downloads: p('downloads'), drives };
});
ipcMain.handle('bv:list', async (e, dir) => {
  try {
    const ents = await fs.promises.readdir(dir, { withFileTypes: true });
    const out = [];
    const want = ents.filter((d) => !SKIP.test(d.name) && (d.isDirectory() || (d.isFile() && BOOK_RE.test(d.name)) || d.isSymbolicLink()));
    // 大きさと日付（まとめて調べる）
    let i = 0;
    const work = async () => {
      while (i < want.length) {
        const d = want[i++];
        const full = path.join(dir, d.name);
        try {
          const st = await fs.promises.stat(full);
          if (st.isDirectory()) out.push({ name: d.name, dir: true, mtime: st.mtimeMs });
          else if (st.isFile() && BOOK_RE.test(d.name)) out.push({ name: d.name, dir: false, size: st.size, mtime: st.mtimeMs });
        } catch (err) { }
      }
    };
    await Promise.all(Array.from({ length: 16 }, work));
    return { ok: true, path: dir, entries: out };
  } catch (err) {
    return { ok: false, path: dir, error: err.code === 'EPERM' || err.code === 'EACCES' ? 'このフォルダは開けません（見る許可がありません）' : err.code === 'ENOENT' ? 'このフォルダは見つかりません' : String(err.message || err) };
  }
});
ipcMain.handle('bv:exists', async (e, f) => { try { await fs.promises.access(f); return true; } catch (err) { return false; } });
ipcMain.on('bv:showInFolder', (e, f) => { try { shell.showItemInFolder(f); } catch (err) { } });

app.on('window-all-closed', () => app.quit());
