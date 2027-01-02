// BookViewer Android版だけで動く部分（今のアプリの app.js・listen.js のあとに読む）
// ・ファイルアプリなどで PDF / ZIP をタップしたら、その本を開く（本棚にある本なら、その本として開く）
// ・本棚にない本は、「本棚に入れて読む」か「見るだけ」かを聞く。入れるときは、開いたあとで取りこむ（読んだ位置はそのまま続く）
// ・読んでいる間は画面を消さない（アプリ側の機能を使う）
'use strict';
(() => {
  const A = window.BVAndroid;
  if (!A) return;
  document.body.classList.add('bv-android');

  // 版の表示に「Android版」を足す
  const baseVer = updateVer;
  window.updateVer = function () { baseVer(); $('ver').textContent += '（Android版 ' + A.version() + '）'; };
  updateVer();

  // 「デスクトップ版サイト」の注意は、アプリでは出さない
  try { $('desktopWarn').hidden = true; } catch (e) { }
  window.desktopModeOn = () => false;

  // ---------- 読んでいる間は画面を消さない ----------
  if (!('wakeLock' in navigator)) {
    const fake = { released: false, type: 'screen', release() { this.released = true; A.keepScreen(false); return Promise.resolve(); }, addEventListener() { } };
    Object.defineProperty(navigator, 'wakeLock', { value: { request: () => { A.keepScreen(true); return Promise.resolve(Object.assign(Object.create(fake), { released: false })); } } });
  }

  // ---------- タップで開いた本のファイルを、丸ごと読まずに使う ----------
  // 今のアプリは、本のファイルから要るところだけを slice で切り出して読む。
  // そこで、ファイルの番号と範囲だけを持つ「まだ読んでいないファイル」を渡し、切り出したときに初めてその部分を読む。
  const REAL_MAX = 64 * 1048576;  // これより小さい切り出し（ページの絵・音声など）は、ふつうの Blob にして渡す
  const URL_OF = (tok) => '/open/' + encodeURIComponent(tok);
  function bytesOf(b64) {
    const s = atob(b64), u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  async function fetchRange(tok, s, e) {
    if (e <= s) return new ArrayBuffer(0);
    const r = await fetch(URL_OF(tok), { headers: { Range: 'bytes=' + s + '-' + (e - 1) } });
    if (!r.ok) throw new Error('ファイルが読めませんでした（' + r.status + '）');
    return r.arrayBuffer();
  }
  class LazyFile {
    constructor(tok, start, end, type, name, lastModified) {
      this.tok = tok; this.start = start; this.end = end; this.type = type || '';
      this.name = name || ''; this.lastModified = lastModified || 0;
    }
    get size() { return this.end - this.start; }
    slice(a, b, type) {
      const n = this.size;
      a = a == null ? 0 : a < 0 ? Math.max(n + a, 0) : Math.min(a, n);
      b = b == null ? n : b < 0 ? Math.max(n + b, 0) : Math.min(b, n);
      if (b < a) b = a;
      const s = this.start + a, e = this.start + b;
      if (e - s <= REAL_MAX) {
        const b64 = A.read(this.tok, s, e);
        if (b64 == null) throw new Error('ファイルが読めませんでした');
        return new Blob([bytesOf(b64)], { type: type || '' });
      }
      return new LazyFile(this.tok, s, e, type, this.name, this.lastModified);
    }
    async arrayBuffer() {
      if (this.size > 1024 * 1048576) throw new Error('大きすぎて一度に読めません（' + Math.round(this.size / 1048576) + ' MB）');
      return fetchRange(this.tok, this.start, this.end);
    }
    async text() { return new TextDecoder().decode(await this.arrayBuffer()); }
    stream() {
      let pos = this.start;
      const end = this.end, tok = this.tok;
      return new ReadableStream({
        async pull(c) {
          if (pos >= end) { c.close(); return; }
          const n = Math.min(4 * 1048576, end - pos);
          c.enqueue(new Uint8Array(await fetchRange(tok, pos, pos + n)));
          pos += n;
        },
      });
    }
  }

  // タップしたファイルを、今のアプリの「本」の形にする
  async function itemOf(f) {
    const type = /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/zip';
    const lazy = () => new LazyFile(f.token, 0, f.size, type, f.name, f.mtime);
    // 取りこんだ本に同じファイル（大きさが同じで、日付か名前が同じ）があれば、それとして開く（読んだ位置・しおりもそのまま）
    let local = [];
    try { local = await dbAll('books'); } catch (e) { }
    const b = local.find((x) => x.size === f.size && x.kind === kindOf(f.name) && ((f.mtime && x.mtime === f.mtime) || x.title.replace(/\.book$/i, '') === baseName(f.name)));
    if (b) return Object.assign({}, b, { title: b.title.replace(/\.book$/i, '') });
    // 本棚にない本：先にそのまま開き、あとで本棚に取りこむ。id は取りこんだあとと同じにして、読んだ位置がそのまま続くようにする
    return {
      id: 'local:' + f.name + ':' + f.size, src: 'dir', title: baseName(f.name), folder: '', kind: kindOf(f.name), size: f.size, mtime: f.mtime,
      handle: { kind: 'file', name: f.name, getFile: async () => lazy() }, tapped: f,
    };
  }

  // ---------- 開いた本を、あとから本棚に取りこむ ----------
  const IMPORT_MAX = 1024 * 1048576;  // これより大きい本は自動では取りこまない（端末の記憶が足りなくなるおそれ）
  const importing = new Set();
  async function importLater(it) {
    const f = it.tapped, id = it.id;
    if (!f || importing.has(id)) return;
    if (f.size > IMPORT_MAX) { toast('大きい本（' + mbText(f.size) + '）なので、本棚には入れていません。入れたいときは「＋ 本を取りこむ」で入れてください', 5000); return; }
    importing.add(id);
    try {
      const r = await fetch(URL_OF(f.token));
      if (!r.ok) throw new Error('ファイルが読めませんでした（' + r.status + '）');
      const blob = await r.blob();
      const file = new Blob([blob], { type: it.kind === 'pdf' ? 'application/pdf' : 'application/zip' });
      const cover = await makeCover(file, it.kind);
      cover.stamp = f.size + ':' + (f.mtime || 0);
      await dbPut('files', id, file);
      await dbPut('covers', id, cover);
      await dbPut('books', id, { id, src: 'local', title: baseName(f.name), kind: it.kind, size: f.size, added: Date.now(), mtime: f.mtime || 0 });
      if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch (e) { } }
      toast('「' + baseName(f.name) + '」を本棚に入れました', 2500);
      if (!R.open && !(window.LISTEN && LISTEN.isOpen()) && !$('library').hidden) showLibrary();
    } catch (e) {
      toast('本棚に入れられませんでした：' + (e && e.name === 'QuotaExceededError' ? '端末の空きが足りません' : errText(e)), 5000);
    } finally { importing.delete(id); }
  }

  // 本棚にない本をタップしたとき：「本棚に入れて読む」か「見るだけ」かを聞く（やめると開かない）
  function askMode(f) {
    return new Promise((done) => {
      const big = f.size > IMPORT_MAX;
      const back = document.createElement('div');
      back.className = 'dlgback bv-ask';
      back.innerHTML = '<div class="dlg"><div class="ask-t"></div><div class="ask-s"></div><div class="mlist">' +
        '<button class="btn" data-m="import">📚 本棚に入れて読む</button>' +
        '<button class="btn" data-m="view">👀 見るだけ（本棚に入れない）</button>' +
        '<button class="btn ask-no" data-m="">やめる</button></div></div>';
      back.querySelector('.ask-t').textContent = '「' + baseName(f.name) + '」';
      back.querySelector('.ask-s').textContent = mbText(f.size) + (big ? '　大きいので本棚には入れられません（1GB まで）' : '');
      if (big) back.querySelector('[data-m="import"]').disabled = true;
      const end = (m) => { back.remove(); done(m); };
      back.addEventListener('click', (e) => {
        const b = e.target.closest('[data-m]');
        if (b) end(b.dataset.m || null);
        else if (e.target === back) end(null);
      });
      document.body.append(back);
    });
  }

  async function openTapped() {
    let f = null;
    try { f = JSON.parse(A.takeOpen() || 'null'); } catch (e) { }
    if (!f) return;
    if (!BOOK_RE.test(f.name)) { alert('「' + f.name + '」は開けません（PDF・ZIP・CBZ だけです）'); return; }
    try {
      const it = await itemOf(f);
      let mode = null;
      if (it.tapped) {  // 本棚にない本：先に聞く
        mode = await askMode(f);
        if (!mode) return;
      }
      if (typeof RESUME !== 'undefined') RESUME.last = null;  // 前回の本より、タップした本を先にする
      if (window.LISTEN && LISTEN.isOpen()) { LISTEN.close(); $('library').hidden = false; }
      if (R.open) { releaseBook(); openBook(it, true); }  // 読んでいる本と入れかえる（「もどる」で本棚へ）
      else {
        if (!$('setView').hidden) $('setView').hidden = true;
        await openItem(it);
      }
      if (mode === 'import') setTimeout(() => importLater(it), 1500);  // 表示を先に。取りこみは少しあとで
    } catch (e) { alert('開けませんでした：' + errText(e)); }
  }
  // アプリが動いている間にタップされたときは、アプリ側からこれが呼ばれる
  window.bvAndroidOpen = () => { openTapped(); };
  // 起動したときに受けとったファイル（本棚を出し終えてから開く）。前回読んでいた本は開かない
  if (A.hasOpen()) {
    try { RESUME.last = null; } catch (e) { }
    setTimeout(openTapped, 300);
  }
})();
