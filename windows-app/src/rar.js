// RAR を読む係（rar-worker.js）を、本ごとに動かす・片づける
'use strict';
const { ipcMain, app } = require('electron');
const { Worker } = require('worker_threads');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DIR = path.join(app.getPath('temp'), 'BookViewer-rar');  // ほどいたページの一時的な置き場所（終了・起動のときに空にする）
const LIVE = 3;                 // 同時に動かしておく係の数
const MAX = 4 * 1073741824;     // 置き場所がこれをこえたら、しばらく使っていない本の分から空ける
const RAR_RE = /\.(rar|cbr|zip|cbz)$/i;
const live = new Map();         // key → 係（古い順）
const used = new Map();         // key → 置いた大きさ（古い順）

const clear = () => { try { fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 2 }); } catch (e) { } };
const inside = (p) => path.resolve(p).startsWith(DIR + path.sep);

function workerOf(file) {
  if (!RAR_RE.test(file) && !inside(file)) throw new Error('本のファイルではありません');
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(file + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 20);
  let w = live.get(key);
  if (w) { live.delete(key); live.set(key, w); return w; }
  for (const [k, o] of live) {  // しばらく使っていない係に休んでもらう（返事を待っているものは残す）
    if (live.size < LIVE) break;
    if (!o.wait.size) { live.delete(k); o.worker.terminate(); }
  }
  let sum = 0; for (const n of used.values()) sum += n;
  for (const [k, n] of used) {
    if (sum <= MAX) break;
    if (live.has(k)) continue;
    try { fs.rmSync(path.join(DIR, k), { recursive: true, force: true }); } catch (e) { }
    used.delete(k); sum -= n;
  }
  const dir = path.join(DIR, key);
  fs.mkdirSync(dir, { recursive: true });
  w = { key, wait: new Map(), n: 0, seen: new Set(), worker: new Worker(path.join(__dirname, 'rar-worker.js'), { workerData: { file, dir } }) };
  const fail = (msg) => { if (live.get(key) === w) live.delete(key); for (const r of w.wait.values()) r.ng(new Error(msg)); w.wait.clear(); };
  w.worker.on('message', (m) => { const r = w.wait.get(m.id); w.wait.delete(m.id); if (!r) return; m.error ? r.ng(new Error(m.error)) : r.ok(m.value); });
  w.worker.on('error', (e) => fail('RAR を読めませんでした（' + e.message + '）'));
  w.worker.on('exit', () => fail('RAR を読む係が止まりました'));
  live.set(key, w);
  return w;
}
function ask(w, idx) {
  return new Promise((ok, ng) => { const id = ++w.n; w.wait.set(id, { ok, ng }); w.worker.postMessage({ id, idx }); });
}
// 失敗は { error } で返す（Electron が付ける英語の前置きを出さないため）
const safe = (fn) => async (e, ...a) => { try { return { value: await fn(...a) }; } catch (err) { return { error: err.message }; } };

ipcMain.handle('bv:rarList', safe((file) => ask(workerOf(file))));
ipcMain.handle('bv:rarGet', safe(async (file, idx) => {
  const w = workerOf(file);
  const r = await ask(w, idx);
  if (!w.seen.has(idx)) { w.seen.add(idx); const n = used.get(w.key) || 0; used.delete(w.key); used.set(w.key, n + r.size); }
  return r;
}));
// ZIP の中に入っている RAR：いったん置き場所に出してから読む
ipcMain.handle('bv:rarPut', safe(async (buf) => {
  const b = Buffer.from(buf);
  const p = path.join(DIR, 'in', crypto.createHash('sha1').update(b).digest('hex') + '.rar');
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  if (!fs.existsSync(p)) { await fs.promises.writeFile(p + '.part', b); await fs.promises.rename(p + '.part', p); }
  return p;
}));

module.exports = {
  DIR,
  start: clear,
  busy: () => live.size > 0 || fs.existsSync(DIR),
  stop: async () => { await Promise.all([...live.values()].map((w) => w.worker.terminate())); live.clear(); clear(); },
};
