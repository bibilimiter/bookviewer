// BookViewer Windows版だけで動く部分（今のアプリの app.js のあとに読む）
// ・本棚のかわりに、エクスプローラーのような「本を選ぶ画面」を出す（左：よく使う場所・ドライブ・最近の本、右：フォルダの中身）
// ・ダブルクリックで開いた本を開く
'use strict';
(() => {
  const D = window.bvDesktop;
  if (!D) return;
  const info = D.info();
  document.body.classList.add('bv-win');

  // 版の表示に「Windows版」を足す
  const baseVer = updateVer;
  window.updateVer = function () { baseVer(); $('ver').textContent += '（Windows版 ' + info.version + '）'; };
  updateVer();

  // 本棚はないので、「本棚」へもどるボタンは「もどる」と書く
  for (const id of ['setBack', 'back', 'lsBack']) {
    const b = $(id); if (!b) continue;
    const sp = b.querySelector('span'); if (sp && sp.textContent === '本棚') sp.textContent = 'もどる';
    b.title = 'もどる';
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PC = '';  // 「PC」（ドライブの一覧）
  const X = {
    places: null, sep: '\\', cur: null, list: [], sel: null, back: [], fwd: [], q: '',
    sort: loadJson('bv_win_sort', { k: 'name', d: 1 }),
    favs: loadJson('bv_win_favs', []),
    recent: loadJson('bv_win_recent', []),
    token: 0,
  };

  // ---------- 場所の名前の計算 ----------
  const isRoot = (p) => (X.sep === '\\' ? /^[A-Za-z]:\\?$/.test(p) : p === '/');
  const join = (dir, name) => (dir.endsWith(X.sep) ? dir + name : dir + X.sep + name);
  function parentOf(p) {
    if (p === PC || p == null) return null;
    if (isRoot(p)) return PC;
    const i = p.replace(/[\\/]+$/, '').lastIndexOf(X.sep);
    if (i < 0) return PC;
    const up = p.slice(0, i);
    return X.sep === '\\' ? (/^[A-Za-z]:$/.test(up) ? up + '\\' : up) : (up || '/');
  }
  const nameOf = (p) => (p === PC ? 'PC' : isRoot(p) ? (X.sep === '\\' ? p.slice(0, 2) : '/') : p.replace(/[\\/]+$/, '').split(X.sep).pop());
  const dateText = (t) => { if (!t) return ''; const d = new Date(t); const z = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '/' + z(d.getMonth() + 1) + '/' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()); };
  const sizeText = (n) => (n == null ? '' : n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  // ---------- 本のファイルを、丸ごと読まずに使う ----------
  // 今のアプリは、本のファイルから要るところだけを slice で切り出して読む。
  // そこで、ファイルの場所と範囲だけを持つ「まだ読んでいないファイル」を渡し、切り出したときに初めてその部分を読む。
  // （ブラウザの File に丸ごと入れると、2GB をこえる本が開けない）
  const REAL_MAX = 64 * 1048576;  // これより小さい切り出し（ページの絵・音声など）は、ふつうの Blob にして渡す
  class LazyFile {
    constructor(path, start, end, type, name, lastModified) {
      this.path = path; this.start = start; this.end = end; this.type = type || '';
      this.name = name || ''; this.lastModified = lastModified || 0;
    }
    get size() { return this.end - this.start; }
    slice(a, b, type) {
      const n = this.size;
      a = a == null ? 0 : a < 0 ? Math.max(n + a, 0) : Math.min(a, n);
      b = b == null ? n : b < 0 ? Math.max(n + b, 0) : Math.min(b, n);
      if (b < a) b = a;
      const s = this.start + a, e = this.start + b;
      if (e - s <= REAL_MAX) return new Blob([D.readRange(this.path, s, e)], { type: type || '' });
      return new LazyFile(this.path, s, e, type, this.name, this.lastModified);
    }
    async arrayBuffer() {
      if (this.size > 1024 * 1048576) throw new Error('大きすぎて一度に読めません（' + Math.round(this.size / 1048576) + ' MB）');
      return D.readRange(this.path, this.start, this.end);
    }
    async text() { return new TextDecoder().decode(await this.arrayBuffer()); }
    stream() {
      let pos = this.start;
      const end = this.end, path = this.path;
      return new ReadableStream({
        pull(c) {
          if (pos >= end) { c.close(); return; }
          const n = Math.min(1048576, end - pos);
          c.enqueue(new Uint8Array(D.readRange(path, pos, pos + n)));
          pos += n;
        },
      });
    }
  }

  // 本のファイルを、今のアプリの「本」の形にする（読んだ位置などは、ファイルの場所ごとに覚える）
  function bookItem(full, name, size, mtime, dir) {
    const type = /\.pdf$/i.test(name) ? 'application/pdf' : 'application/zip';
    return {
      id: 'file:' + full, src: 'dir', title: baseName(name), folder: dir, kind: kindOf(name), size, mtime, path: full,
      handle: { kind: 'file', name, getFile: async () => new LazyFile(full, 0, size, type, name, mtime) },
    };
  }

  // ---------- 画面を作る ----------
  const lib = $('library');
  const xp = document.createElement('div');
  xp.id = 'xp';
  xp.innerHTML = `
    <div class="xp-bar">
      <button class="xp-btn" id="xpBack" title="もどる（Alt＋←）">←</button>
      <button class="xp-btn" id="xpFwd" title="進む（Alt＋→）">→</button>
      <button class="xp-btn" id="xpUp" title="一つ上のフォルダ（Backspace）">↑</button>
      <div class="xp-path" id="xpPath" title="ここを押すと、場所を打ちこめます（Ctrl＋L）"></div>
      <input class="xp-pathin" id="xpPathIn" hidden spellcheck="false">
      <button class="xp-btn" id="xpFav" title="よく使う場所に入れる・はずす">☆</button>
      <input class="xp-q" id="xpQ" type="search" placeholder="🔍 この中で探す" autocomplete="off">
    </div>
    <div class="xp-body">
      <nav class="xp-side" id="xpSide"></nav>
      <div class="xp-main">
        <div class="xp-head" id="xpHead">
          <span data-k="name">名前</span><span data-k="pos">読んだところ</span><span data-k="date">更新日時</span><span data-k="size">サイズ</span>
        </div>
        <div class="xp-list" id="xpList" tabindex="0"></div>
      </div>
    </div>
    <div class="xp-status" id="xpStatus"></div>`;
  lib.prepend(xp);
  const listEl = xp.querySelector('#xpList');

  // ---------- 左の欄 ----------
  function renderSide() {
    const P = X.places || {};
    const sec = (title, rows) => (rows.length ? '<div class="xp-st">' + title + '</div>' + rows.join('') : '');
    const row = (p, icon, label, cls) => `<div class="xp-si${cls ? ' ' + cls : ''}${X.cur === p ? ' on' : ''}" data-go="${esc(p)}" title="${esc(p || 'PC')}"><span class="xp-ic">${icon}</span>${esc(label)}</div>`;
    const quick = [['desktop', '🖥️', 'デスクトップ'], ['documents', '📄', 'ドキュメント'], ['downloads', '⬇️', 'ダウンロード']]
      .filter(([k]) => P[k]).map(([k, i, l]) => row(P[k], i, l));
    const favs = X.favs.map((p) => row(p, '⭐', nameOf(p)));
    const drives = [row(PC, '💻', 'PC')].concat((P.drives || []).map((d) => row(d, '💽', X.sep === '\\' ? 'ドライブ (' + d.slice(0, 2) + ')' : d)));
    const rec = X.recent.slice(0, 12).map((r) => `<div class="xp-si xp-rec" data-open="${esc(r.p)}" title="${esc(r.p)}"><span class="xp-ic">${/\.pdf$/i.test(r.p) ? '📕' : '📗'}</span>${esc(baseName(r.p.split(/[\\/]/).pop()))}</div>`);
    $('xpSide').innerHTML = sec('よく使う場所', quick.concat(favs)) + sec('PC', drives) + sec('最近読んだ本', rec);
  }
  $('xpSide').addEventListener('click', (e) => {
    const g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
    const o = e.target.closest('[data-open]'); if (o) openPath(o.dataset.open);
  });

  // ---------- 右の欄（フォルダの中身） ----------
  async function go(p, how) {
    if (p == null) return;
    if (how !== 'hist' && X.cur != null && p !== X.cur) { X.back.push(X.cur); X.fwd = []; }
    const tok = ++X.token;
    X.cur = p; X.q = ''; $('xpQ').value = '';
    if (how !== 'keep') X.sel = null;
    saveJson('bv_win_dir', p);
    renderPath();
    renderSide();
    let res;
    if (p === PC) res = { ok: true, entries: (X.places.drives || []).map((d) => ({ name: d, dir: true, drive: true })) };
    else { $('xpStatus').textContent = '読みこんでいます…'; res = await D.list(p); }
    if (tok !== X.token) return;
    if (!res.ok) { X.list = []; renderList(res.error); return; }
    X.list = res.entries.map((e) => (e.dir ? { ...e, full: e.drive ? e.name : join(p, e.name) }
      : { ...e, full: join(p, e.name), item: bookItem(join(p, e.name), e.name, e.size, e.mtime, p) }));
    // 続きの巻（〇〇 2巻 など）を、同じフォルダの中から探せるようにする
    LIB.items = X.list.filter((e) => e.item).map((e) => e.item);
    renderList();
  }
  function sorted(list = X.list, word = X.q) {
    const { k, d } = X.sort;
    const q = normTitle(word);
    const rows = list.filter((e) => !q || normTitle(e.name).includes(q));
    const posT = (e) => (e.item ? loadJson('bv_pos_' + e.item.id, {}).t || 0 : 0);
    const cmp = (a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;  // フォルダが先
      let r = 0;
      if (k === 'date') r = (a.mtime || 0) - (b.mtime || 0);
      else if (k === 'size') r = (a.size || 0) - (b.size || 0);
      else if (k === 'pos') r = posT(a) - posT(b);
      return (r * d) || collator.compare(a.name, b.name) * (k === 'name' ? d : 1);
    };
    return rows.sort(cmp);
  }
  function renderList(err) {
    X.rows = err ? [] : sorted();
    xp.querySelectorAll('#xpHead span').forEach((s) => { s.classList.toggle('on', s.dataset.k === X.sort.k); s.dataset.d = X.sort.d > 0 ? '▲' : '▼'; });
    if (err) { listEl.innerHTML = '<p class="xp-empty">' + esc(err) + '</p>'; $('xpStatus').textContent = ''; return; }
    const html = X.rows.map((e, i) => {
      if (e.dir) return `<div class="xp-row dir" data-i="${i}"><span class="xp-name"><span class="xp-ic">${e.drive ? '💽' : '📁'}</span>${esc(e.drive && X.sep === '\\' ? 'ドライブ (' + e.name.slice(0, 2) + ')' : e.name)}</span><span></span><span>${dateText(e.mtime)}</span><span></span></div>`;
      const pg = progressOf(e.item);
      const bar = pg.ratio ? `<span class="xp-bar2"><i style="width:${Math.round(pg.ratio * 100)}%"></i></span>` : '';
      return `<div class="xp-row book${pg.ratio >= 1 ? ' done' : ''}" data-i="${i}"><span class="xp-name"><span class="xp-ic">${e.item.kind === 'pdf' ? '📕' : '📗'}</span>${esc(e.name)}</span><span class="xp-pos">${bar}${esc(pg.text)}</span><span>${dateText(e.mtime)}</span><span class="xp-num">${sizeText(e.size)}</span></div>`;
    }).join('');
    listEl.innerHTML = html || '<p class="xp-empty">' + (X.q ? '「' + esc(X.q) + '」に合うものはありません' : X.cur === PC ? '' : 'このフォルダには、フォルダも本（PDF・ZIP・CBZ）もありません') + '</p>';
    const nb = X.rows.filter((e) => !e.dir).length, nd = X.rows.length - nb;
    $('xpStatus').textContent = (nd ? 'フォルダ ' + nd + ' ・ ' : '') + '本 ' + nb + ' 冊　　BookViewer ' + APP_VERSION + '（Windows版 ' + info.version + '）';
    $('xpFav').textContent = X.favs.includes(X.cur) ? '★' : '☆';
    $('xpFav').hidden = X.cur === PC;
    if (X.sel != null) select(X.rows.findIndex((e) => e.full === X.sel), true);
  }
  function renderPath() {
    const parts = [];
    for (let p = X.cur; p != null; p = parentOf(p)) parts.unshift(p);
    $('xpPath').innerHTML = parts.map((p) => `<span class="xp-crumb" data-go="${esc(p)}">${esc(nameOf(p))}</span>`).join('<span class="xp-gt">›</span>');
    $('xpBack').disabled = !X.back.length; $('xpFwd').disabled = !X.fwd.length; $('xpUp').disabled = X.cur === PC;
  }
  function select(i, scroll) {
    listEl.querySelectorAll('.xp-row.sel').forEach((r) => r.classList.remove('sel'));
    const r = listEl.querySelector('.xp-row[data-i="' + i + '"]');
    if (!r) { X.sel = null; return; }
    r.classList.add('sel'); X.sel = X.rows[i].full;
    if (scroll) r.scrollIntoView({ block: 'nearest' });
  }
  function openRow(i) {
    const e = X.rows[i]; if (!e) return;
    if (e.dir) go(e.full);
    else openBookItem(e.item);
  }
  async function openBookItem(it) {
    X.sel = it.path;
    X.recent = [{ p: it.path, t: Date.now() }].concat(X.recent.filter((r) => r.p !== it.path)).slice(0, 30);
    saveJson('bv_win_recent', X.recent);
    try { await openItem(it); } catch (e) { alert('開けませんでした：' + errText(e)); }
  }
  // 最近の本・ダブルクリックした本：そのフォルダを出してから開く（本を閉じると、そのフォルダにもどる）
  async function openPath(full) {
    if (!(await D.exists(full))) { alert('「' + full + '」が見つかりません（移したか、消したかもしれません）'); X.recent = X.recent.filter((r) => r.p !== full); saveJson('bv_win_recent', X.recent); renderSide(); return; }
    const dir = parentOf(full);
    await go(dir);
    const e = X.list.find((x) => x.full === full);
    if (e) openBookItem(e.item);
  }

  listEl.addEventListener('click', (e) => { const r = e.target.closest('.xp-row'); if (r) select(+r.dataset.i); });
  listEl.addEventListener('dblclick', (e) => { const r = e.target.closest('.xp-row'); if (r) openRow(+r.dataset.i); });
  xp.querySelector('#xpHead').addEventListener('click', (e) => {
    const k = e.target.closest('[data-k]'); if (!k) return;
    X.sort = { k: k.dataset.k, d: X.sort.k === k.dataset.k ? -X.sort.d : (k.dataset.k === 'name' ? 1 : -1) };
    saveJson('bv_win_sort', X.sort); renderList();
  });
  $('xpPath').addEventListener('click', (e) => {
    const c = e.target.closest('[data-go]');
    if (c) { go(c.dataset.go); return; }
    editPath();
  });
  function editPath() {
    const inp = $('xpPathIn');
    $('xpPath').hidden = true; inp.hidden = false; inp.value = X.cur === PC ? '' : X.cur; inp.focus(); inp.select();
  }
  $('xpPathIn').addEventListener('keydown', async (e) => {
    e.stopPropagation();  // ここで押した Enter で、下の一覧の本まで開かないように
    if (e.key === 'Escape') { e.target.blur(); return; }
    if (e.key !== 'Enter') return;
    let v = e.target.value.trim().replace(/^"|"$/g, '');
    e.target.blur();
    if (!v) { go(PC); return; }
    if (X.sep === '\\' && /^[A-Za-z]:$/.test(v)) v += '\\';
    if (BOOK_RE.test(v) && (await D.exists(v))) { openPath(v); return; }
    go(v);
  });
  $('xpPathIn').addEventListener('blur', () => { $('xpPathIn').hidden = true; $('xpPath').hidden = false; });
  $('xpBack').onclick = () => { if (X.back.length) { X.fwd.push(X.cur); go(X.back.pop(), 'hist'); } };
  $('xpFwd').onclick = () => { if (X.fwd.length) { X.back.push(X.cur); go(X.fwd.pop(), 'hist'); } };
  $('xpUp').onclick = () => { const p = parentOf(X.cur); if (p != null) { const from = X.cur; go(p).then(() => { X.sel = from; renderList(); }); } };
  $('xpFav').onclick = () => {
    if (X.cur === PC) return;
    X.favs = X.favs.includes(X.cur) ? X.favs.filter((p) => p !== X.cur) : X.favs.concat([X.cur]);
    saveJson('bv_win_favs', X.favs); renderSide(); renderList();
  };
  let qt = 0;
  $('xpQ').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { X.q = $('xpQ').value; renderList(); }, 150); });

  // キー：↑↓でえらぶ、Enter で開く、Backspace で上へ、Alt＋←→ でもどる・進む、Ctrl＋L で場所、Ctrl＋F で探す、F5 で読みなおし
  document.addEventListener('keydown', (e) => {
    if (lib.hidden || $('xpPathIn') === document.activeElement) return;
    const inQ = document.activeElement === $('xpQ');
    if (e.key === 'F5') { e.preventDefault(); go(X.cur, 'hist'); return; }
    if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) { e.preventDefault(); editPath(); return; }
    if (e.ctrlKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); $('xpQ').focus(); return; }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); $('xpBack').onclick(); return; }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); $('xpFwd').onclick(); return; }
    if (inQ && e.key !== 'ArrowDown' && e.key !== 'Enter') return;
    const i = X.sel == null ? -1 : X.rows.findIndex((r) => r.full === X.sel);
    if (e.key === 'ArrowDown') { e.preventDefault(); select(Math.min(X.rows.length - 1, i + 1), true); listEl.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(Math.max(0, i - 1), true); }
    else if (e.key === 'Home') { e.preventDefault(); select(0, true); }
    else if (e.key === 'End') { e.preventDefault(); select(X.rows.length - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); if (i >= 0) openRow(i); else if (X.rows.length) openRow(0); }
    else if (e.key === 'Backspace') { e.preventDefault(); $('xpUp').onclick(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {  // 頭の文字で飛ぶ
      const ch = e.key.toLowerCase();
      const n = X.rows.length;
      for (let k = 1; k <= n; k++) { const j = (i + k) % n; if (X.rows[j].name.toLowerCase().startsWith(ch)) { select(j, true); break; } }
    }
  });

  // 今のアプリが「本棚を出す」ときは、この画面を出しなおす（本を閉じたとき、読んだところを新しくする）
  window.showLibrary = async function () {
    updateVer();
    if (X.cur == null) return;
    if (R.item && R.item.path) X.sel = R.item.path;
    else if (R.item && R.item.parent && R.item.parent.path) X.sel = R.item.parent.path;
    else if (SET.item && SET.item.path) X.sel = SET.item.path;
    await go(X.cur, 'keep');
    listEl.focus();
  };

  // ---------- 読む画面（Windows版）：めくるのはマウスのホイールとキーだけ。上下のボタンは窓では出したまま、画面いっぱいでは隠す ----------
  const reader = $('reader'), stage = $('stage');
  const isFs = () => !!document.fullscreenElement;
  // マウスのクリック・ドラッグではめくらない（指で触るタッチ画面は、今までどおり）
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || R.sel || R.z > 1) return;  // 拡大中は、ドラッグで動かせるように今のまま
    e.stopImmediatePropagation();
    if (!$('viewPanel').hidden) closeView();
  }, true);
  stage.addEventListener('click', (e) => {  // PDF の中のリンクは、クリックで開く
    if (R.sel || R.z > 1) return;
    const r = stage.getBoundingClientRect();
    const lk = linkAt(e.clientX - r.left, e.clientY - r.top);
    if (lk) followLink(lk);
  });
  stage.addEventListener('dblclick', (e) => { if (!R.sel && e.button === 0) toggleFull(); });  // ダブルクリックで画面いっぱいの切りかえ
  // 拡大中にクリックしたとき（今のアプリはまん中で上下のボタンを出し入れ、はしでめくる）：マウスでは何もしない
  const baseTap = onTap;
  let lastType = 'mouse';
  stage.addEventListener('pointerdown', (e) => { lastType = e.pointerType; }, true);
  window.onTap = function (x, y) {
    if (lastType !== 'mouse') return baseTap(x, y);
    const lk = linkAt(x, y); if (lk) followLink(lk);
  };
  // 上下のボタン：窓のときはいつも出す（ページはボタンの間に出す）。画面いっぱいのときは隠し、マウスを上か下のはしに寄せると出す
  const baseSetUi = setUi;
  window.setUi = function (on) { baseSetUi(isFs() ? !!on : true); };
  function fitStage() {
    const fs = isFs();
    document.body.classList.toggle('bv-fs', fs);
    if (!fs) {
      document.body.style.setProperty('--bvTop', $('topBar').offsetHeight + 'px');
      document.body.style.setProperty('--bvBot', $('bottomBar').offsetHeight + 'px');
    }
  }
  let lastFs = isFs();
  document.addEventListener('fullscreenchange', () => {
    const fs = isFs();
    if (fs === lastFs) return;
    lastFs = fs;
    fitStage();
    baseSetUi(!fs);
    window.dispatchEvent(new Event('resize'));  // ページを今の広さに合わせて出しなおす
  });
  window.addEventListener('resize', () => { if (!isFs()) fitStage(); });
  new MutationObserver(() => { if (!reader.hidden) { fitStage(); window.dispatchEvent(new Event('resize')); } }).observe(reader, { attributes: true, attributeFilter: ['hidden'] });
  // F11：画面いっぱいの切りかえ。Esc：画面いっぱいをやめる
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F11') { e.preventDefault(); if (!reader.hidden || (window.LISTEN && LISTEN.isOpen())) toggleFull(); }
    else if (e.key === 'Escape' && isFs()) { e.preventDefault(); document.exitFullscreen().catch(() => { }); }
  }, true);
  const panelsOpen = () => ['viewPanel', 'searchPanel', 'markPanel', 'tocPanel'].some((id) => $(id) && !$(id).hidden);
  document.addEventListener('mousemove', (e) => {
    if (!isFs() || reader.hidden) return;
    if (e.target.closest && e.target.closest('#bvSide')) return;  // 左の一覧の上では、上下のボタンを出さない
    const edge = 70;
    const near = e.clientY < edge || e.clientY > window.innerHeight - edge;
    const overBar = e.target.closest && e.target.closest('#topBar, #bottomBar');
    if (near || overBar) { if (reader.classList.contains('hideui')) baseSetUi(true); }
    else if (!reader.classList.contains('hideui') && !panelsOpen()) baseSetUi(false);
  });

  // ---------- 下のページ移動バー：カーソルを当てると、そのページの小さな絵とページ番号を出す ----------
  const slider = $('slider');
  const pv = document.createElement('div');
  pv.id = 'bvPreview'; pv.hidden = true;
  pv.innerHTML = '<div class="bvpv-img"></div><div class="bvpv-no"></div>';
  reader.append(pv);
  const PV_H = 220;  // 絵の高さ（画面の点）
  const pvCache = new Map();  // ページ → 小さな絵（canvas）
  let pvSrc = null, pvTok = 0, pvTimer = 0, pvPage = -1;
  async function makePreview(src, i) {
    const dpr = window.devicePixelRatio || 1;
    const pg = await src.load(i);
    try {
      const h = Math.round(PV_H * dpr), w = Math.max(1, Math.round(h * pg.w / pg.h));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      if (pg.page) {  // PDF：小さく描く
        const vp = pg.page.getViewport({ scale: h / pg.h });
        await pg.page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      } else {  // 漫画：画像を小さくする
        if (pg.el.decode) await pg.el.decode().catch(() => { });
        c.getContext('2d').drawImage(pg.el, 0, 0, w, h);
      }
      return c;
    } finally {
      if (pg.page) { if (pg.job) pg.job.cancel(); pg.el.width = pg.el.height = 0; }  // PDF のページそのものは、読む画面でも使うので片づけない
      else pg.free();
    }
  }
  function pageAtX(x) {
    const r = slider.getBoundingClientRect();
    const min = +slider.min || 1, max = +slider.max || 1;
    const pad = 8;  // つまみの半分
    let f = (x - r.left - pad) / Math.max(1, r.width - pad * 2);
    f = Math.max(0, Math.min(1, f));
    if (slider.classList.contains('rtl')) f = 1 - f;
    return Math.round(min + f * (max - min)) - 1;  // 0 から
  }
  function xOfPage(i) {
    const r = slider.getBoundingClientRect();
    const min = +slider.min || 1, max = +slider.max || 1;
    let f = max > min ? (i + 1 - min) / (max - min) : 0;
    if (slider.classList.contains('rtl')) f = 1 - f;
    return r.left + 8 + f * (r.width - 16);
  }
  function showPreview(i, x) {
    if (!R.open || !R.src) return;
    if (pvSrc !== R.src) { pvCache.clear(); pvSrc = R.src; }
    i = Math.max(0, Math.min(R.src.count - 1, i));
    pv.hidden = false;
    pv.querySelector('.bvpv-no').textContent = (i + 1) + ' / ' + R.src.count;
    const box = pv.querySelector('.bvpv-img');
    box.style.filter = getComputedStyle($('pages')).filter;  // 夜用の色などは、読む画面と同じに
    const place = () => {
      const w = pv.offsetWidth;
      pv.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, x - w / 2)) + 'px';
      pv.style.bottom = (window.innerHeight - $('bottomBar').getBoundingClientRect().top + 8) + 'px';
    };
    if (pvPage === i && box.firstChild) { place(); return; }
    pvPage = i;
    const c = pvCache.get(i);
    if (c) { box.replaceChildren(c); place(); return; }
    box.replaceChildren(); box.style.width = Math.round(PV_H * 0.7) + 'px';
    place();
    const tok = ++pvTok, src = R.src;
    clearTimeout(pvTimer);
    pvTimer = setTimeout(async () => {
      try {
        const cv = await makePreview(src, i);
        if (src !== pvSrc) return;
        pvCache.set(i, cv);
        if (pvCache.size > 80) pvCache.delete(pvCache.keys().next().value);
        if (tok !== pvTok || pv.hidden) return;
        box.style.width = ''; box.replaceChildren(cv); place();
      } catch (e) { }
    }, 60);
  }
  function hidePreview() { pv.hidden = true; pvPage = -1; clearTimeout(pvTimer); pvTok++; }
  slider.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') showPreview(pageAtX(e.clientX), e.clientX); });
  slider.addEventListener('pointerleave', () => { if (!slider.matches(':active')) hidePreview(); });
  slider.addEventListener('input', () => { const i = +slider.value - 1; showPreview(i, xOfPage(i)); });
  slider.addEventListener('change', () => setTimeout(() => { if (!slider.matches(':hover')) hidePreview(); }, 0));
  new MutationObserver(() => { if (reader.hidden || reader.classList.contains('hideui')) hidePreview(); }).observe(reader, { attributes: true, attributeFilter: ['hidden', 'class'] });

  // ---------- 読む画面の左はしの一覧：カーソルを左はしに寄せると出て、離すと隠れる ----------
  // 左：フォルダ（開いてたどれる）、右：そのフォルダの本を表紙つきで。1回押すと、読む画面のまま、その本に切りかわる
  const S = { cur: null, list: [], rows: [], back: [], fwd: [], q: '', exp: new Set(), kids: new Map(), token: 0, forBook: null, urls: [], jobs: [], busy: false, bad: new Set() };
  const side = document.createElement('div');
  side.id = 'bvSide'; side.hidden = true;
  side.innerHTML = `
    <div class="bvs-hd">
      <div class="bvs-bar"><button class="xp-btn" data-a="back" title="もどる">←</button><button class="xp-btn" data-a="fwd" title="進む">→</button><button class="xp-btn" data-a="up" title="一つ上のフォルダ">↑</button><div class="bvs-path"></div></div>
      <div class="bvs-bar"><input class="xp-q bvs-q" type="search" placeholder="🔍 この中で探す" autocomplete="off"><button class="xp-btn bvs-sort" data-a="sort" title="並べかえる項目を変える"></button><button class="xp-btn" data-a="dir" title="逆の順にする"></button></div>
    </div>
    <div class="bvs-body"><nav class="bvs-tree"></nav><div class="bvs-list"></div></div>`;
  reader.append(side);
  const sq = (s) => side.querySelector(s);
  const sTree = sq('.bvs-tree'), sList = sq('.bvs-list'), sQ = sq('.bvs-q');
  const curBook = () => (R.item ? R.item.path || (R.item.parent && R.item.parent.path) || null : null);

  const driveName = (d) => (X.sep === '\\' ? 'ドライブ (' + d.slice(0, 2) + ')' : d);
  function sideTree() {
    const P = X.places || {};
    const row = (p, label, icon, lv, fold) => `<div class="bvs-t${S.cur === p ? ' on' : ''}" data-go="${esc(p)}" title="${esc(p)}" style="padding-left:${6 + lv * 14}px"><span class="bvs-tw"${fold ? ` data-exp="${esc(p)}"` : ''}>${fold ? (S.exp.has(p) ? '▾' : '▸') : ''}</span>${icon} ${esc(label)}</div>`;
    const walk = (p, label, icon, lv) => row(p, label, icon, lv, true) +
      (S.exp.has(p) ? (S.kids.get(p) || []).map((n) => walk(join(p, n), n, '📁', lv + 1)).join('') : '');
    const quick = [['desktop', '🖥️', 'デスクトップ'], ['documents', '📄', 'ドキュメント'], ['downloads', '⬇️', 'ダウンロード']]
      .filter(([k]) => P[k]).map(([k, i, l]) => row(P[k], l, i, 0)).concat(X.favs.map((p) => row(p, nameOf(p), '⭐', 0)));
    const rec = X.recent.slice(0, 8).map((r) => `<div class="bvs-t" data-open="${esc(r.p)}" title="${esc(r.p)}"><span class="bvs-tw"></span>${/\.pdf$/i.test(r.p) ? '📕' : '📗'} ${esc(baseName(r.p.split(/[\\/]/).pop()))}</div>`);
    const y = sTree.scrollTop;
    sTree.innerHTML = '<div class="xp-st">よく使う場所</div>' + quick.join('') + '<div class="xp-st">PC</div>' +
      (P.drives || []).map((d) => walk(d, driveName(d), '💽', 0)).join('') + (rec.length ? '<div class="xp-st">最近読んだ本</div>' + rec.join('') : '');
    sTree.scrollTop = y;
  }
  async function loadKids(p) {
    const r = await D.list(p);
    S.kids.set(p, r.ok ? r.entries.filter((e) => e.dir).map((e) => e.name).sort(collator.compare) : []);
  }

  // how：'hist' は もどる・進む
  async function sideGo(p, how) {
    if (p == null) return;
    if (how !== 'hist' && S.cur != null && S.cur !== p) { S.back.push(S.cur); S.fwd = []; }
    const tok = ++S.token, moved = S.cur !== p;
    S.cur = p;
    if (moved) { S.q = ''; sQ.value = ''; S.list = []; sideRender('読みこんでいます…'); }
    const up = [];
    for (let a = parentOf(p); a; a = parentOf(a)) up.push(a);
    up.forEach((a) => S.exp.add(a));
    sideTree();
    const [res] = await Promise.all([
      p === PC ? { ok: true, entries: (X.places.drives || []).map((d) => ({ name: d, dir: true, drive: true })) } : D.list(p),
      ...up.filter((a) => !S.kids.has(a)).map(loadKids),
    ]);
    if (tok !== S.token) return;
    S.list = res.ok ? res.entries.map((e) => (e.dir ? { ...e, full: e.drive ? e.name : join(p, e.name) }
      : { ...e, full: join(p, e.name), item: bookItem(join(p, e.name), e.name, e.size, e.mtime, p) })) : [];
    sideTree();
    sideRender(res.ok ? '' : res.error);
    if (moved) {
      const t = sTree.querySelector('.bvs-t.on:not([data-open])'); if (t) t.scrollIntoView({ block: 'nearest' });
      const b = sList.querySelector('.bvs-it.on'); if (b) b.scrollIntoView({ block: 'center' }); else sList.scrollTop = 0;
    }
  }
  const SORTS = [['name', '名前'], ['date', '日付'], ['size', '大きさ'], ['pos', '読んだ順']];
  const seen = new IntersectionObserver((es) => {  // 見えている本の表紙だけ作る
    for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); sideCover(e.target); }
  }, { root: sList, rootMargin: '150px' });
  function sideRender(msg) {
    seen.disconnect(); S.jobs = [];
    S.urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    sq('.bvs-path').textContent = S.cur === PC ? 'PC' : S.cur; sq('.bvs-path').title = S.cur || 'PC';
    sq('[data-a=back]').disabled = !S.back.length; sq('[data-a=fwd]').disabled = !S.fwd.length; sq('[data-a=up]').disabled = S.cur === PC;
    sq('.bvs-sort').textContent = (SORTS.find((s) => s[0] === X.sort.k) || SORTS[0])[1];
    sq('[data-a=dir]').textContent = X.sort.d > 0 ? '▲' : '▼';
    S.rows = msg ? [] : sorted(S.list, S.q);
    const cur = curBook();
    sList.innerHTML = S.rows.map((e, i) => (e.dir
      ? `<div class="bvs-it" data-i="${i}"><div class="bvs-cv fd">${e.drive ? '💽' : '📁'}</div><div class="bvs-nm"><b>${esc(e.drive ? driveName(e.name) : e.name)}</b></div></div>`
      : `<div class="bvs-it bk${e.full === cur ? ' on' : ''}" data-i="${i}" title="${esc(e.name)}"><div class="bvs-cv">${e.item.kind === 'pdf' ? '📕' : '📗'}</div><div class="bvs-nm"><b>${esc(e.name)}</b><span class="bvs-sm">${dateText(e.mtime)}　${sizeText(e.size)}</span><span class="bvs-pg"></span><div class="bvs-pb"><i></i></div></div></div>`)).join('')
      || '<p class="xp-empty">' + esc(msg || (S.q ? '合うものはありません' : 'フォルダも本もありません')) + '</p>';
    sList.querySelectorAll('.bk').forEach((el) => { sideProgress(el, null); seen.observe(el); });
  }
  function sideProgress(el, c) {
    const it = S.rows[+el.dataset.i].item, pos = loadJson('bv_pos_' + it.id, null);
    let pg = progressOf(it, c && !c.set && !c.listen ? c.n : 0);
    if (c && c.listen) pg = { text: '🎧 聞く本', ratio: 0 };
    else if ((c && c.set) || (pos && pos.vol)) pg = { text: (c ? '全' + c.n + '巻・' : '') + (pos && pos.vol ? '「' + baseName(pos.vol) + '」まで' : '未読'), ratio: 0 };
    el.querySelector('.bvs-pg').textContent = pg.text;
    el.querySelector('.bvs-pb i').style.width = Math.round(pg.ratio * 100) + '%';
    el.classList.toggle('done', pg.ratio >= 1);
  }
  async function sideCover(el) {
    const it = S.rows[+el.dataset.i].item, stamp = it.size + ':' + it.mtime;
    let c = null;
    try { c = await dbGet('covers', it.id); } catch (e) { }
    if (!el.isConnected) return;
    if (c && c.stamp === stamp) putCover(el, c);
    else if (!S.bad.has(it.id + stamp)) { S.jobs.push({ el, it, stamp }); coverJobs(); }
  }
  function putCover(el, c) {
    if (!el.isConnected) return;
    sideProgress(el, c);
    if (!c.blob) return;
    const u = URL.createObjectURL(c.blob), img = new Image();
    S.urls.push(u); img.src = u; img.draggable = false;
    el.querySelector('.bvs-cv').replaceChildren(img);
  }
  async function coverJobs() {  // 1冊ずつ作る。一覧を隠している間は休む
    if (S.busy) return;
    S.busy = true;
    while (S.jobs.length && !side.hidden) {
      const j = S.jobs.shift();
      if (!j.el.isConnected) continue;
      try {
        const c = await makeCover(await j.it.handle.getFile(), j.it.kind);
        c.stamp = j.stamp;
        await dbPut('covers', j.it.id, c);
        putCover(j.el, c);
      } catch (e) { S.bad.add(j.it.id + j.stamp); }
    }
    S.busy = false;
  }

  // 読む画面のまま、別の本に切りかえる
  let swTok = 0;
  async function sideOpen(it) {
    if (it.path === curBook()) { sideHide(); return; }
    const tok = ++swTok;
    let vols = null, listen = false;
    if (it.kind === 'zip') {
      try {
        const zip = await openZip(await getBookFile(it));
        listen = !!(window.LISTEN && await LISTEN.bookManifest(zip));
        if (!listen) vols = zipVolumes(zip);
      } catch (e) { alert('開けませんでした：' + errText(e)); return; }
    }
    if (tok !== swTok || !R.open) return;
    await go(it.folder);  // 「もどる」で、この本のあるフォルダに出る。続きの巻もここから探す
    if (tok !== swTok || !R.open) return;
    X.sel = it.path;
    X.recent = [{ p: it.path, t: Date.now() }].concat(X.recent.filter((r) => r.p !== it.path)).slice(0, 30);
    saveJson('bv_win_recent', X.recent);
    if (listen) {  // 🎧 の本は別の画面なので、読む画面を閉じてから開く
      SET.open = false; sideHide();
      history.back();
      for (let i = 0; i < 100 && (R.open || lib.hidden); i++) await new Promise((r) => setTimeout(r, 20));
      setTimeout(() => openItem(it), 100);
      return;
    }
    S.forBook = it.path;
    releaseBook();
    if (vols && vols.length > 1) {  // 何巻かのまとめ：読みかけの巻（なければ1巻目）。もどると巻の一覧
      SET.item = it; SET.open = true;
      SET.vols = vols.map((e) => ({ id: it.id + '#' + e.name, title: baseName(e.name), entry: e.name, kind: kindOf(e.name), parent: it, src: it.src, handle: it.handle }));
      const last = loadJson('bv_pos_' + it.id, {}).vol;
      history.pushState({ reader: 1 }, '');
      openBook(SET.vols.find((v) => v.entry === last) || SET.vols[0], true);
    } else {
      SET.open = false;
      openBook(vols && vols.length === 1 ? singleInner(it, vols[0]) : it, true);
    }
    if (isFs()) baseSetUi(false);
    sideTree();
    sList.querySelectorAll('.bk').forEach((el) => el.classList.toggle('on', S.rows[+el.dataset.i].full === it.path));
  }
  async function sideOpenPath(full) {
    if (!(await D.exists(full))) { toast('見つかりません（移したか、消したかもしれません）', 2500); return; }
    await sideGo(parentOf(full));
    const e = S.list.find((x) => x.full === full);
    if (e) sideOpen(e.item);
  }

  side.addEventListener('mousedown', (e) => { if (e.target !== sQ) { e.preventDefault(); sQ.blur(); } });  // キーは読む画面のまま使えるように
  side.addEventListener('click', async (e) => {
    const at = (s) => e.target.closest(s);
    const x = at('[data-exp]');
    if (x) {
      const p = x.dataset.exp;
      if (S.exp.has(p)) S.exp.delete(p); else { S.exp.add(p); await loadKids(p); }
      sideTree(); return;
    }
    if (at('[data-go]')) { sideGo(at('[data-go]').dataset.go); return; }
    if (at('[data-open]')) { sideOpenPath(at('[data-open]').dataset.open); return; }
    if (at('.bvs-it')) { const r = S.rows[+at('.bvs-it').dataset.i]; if (r.dir) sideGo(r.full); else sideOpen(r.item); return; }
    const a = at('[data-a]') && at('[data-a]').dataset.a;
    if (a === 'back') { S.fwd.push(S.cur); sideGo(S.back.pop(), 'hist'); }
    else if (a === 'fwd') { S.back.push(S.cur); sideGo(S.fwd.pop(), 'hist'); }
    else if (a === 'up') sideGo(parentOf(S.cur));
    else if (a === 'sort' || a === 'dir') {
      if (a === 'dir') X.sort = { k: X.sort.k, d: -X.sort.d };
      else { const k = SORTS[(SORTS.findIndex((s) => s[0] === X.sort.k) + 1) % SORTS.length][0]; X.sort = { k, d: k === 'name' ? 1 : -1 }; }
      saveJson('bv_win_sort', X.sort); sideRender();
    }
  });
  let sqt = 0;
  sQ.addEventListener('input', () => { clearTimeout(sqt); sqt = setTimeout(() => { S.q = sQ.value; sideRender(); }, 150); });
  side.addEventListener('keydown', (e) => e.stopPropagation());  // 打ちこんだ字でページが動かないように
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !side.hidden) { e.preventDefault(); e.stopImmediatePropagation(); sideHide(); }
  }, true);

  let inT = 0, outT = 0;
  function sideShow() {
    if (!side.hidden || reader.hidden || !X.places) return;
    side.hidden = false;
    const b = curBook();
    if (S.cur == null || S.forBook !== b) { S.forBook = b; sideGo(b ? parentOf(b) : X.cur); }
    else sideGo(S.cur, 'hist');  // 読んだところ・新しい本を出しなおす
  }
  function sideHide() { clearTimeout(outT); outT = 0; clearTimeout(inT); inT = 0; if (side.hidden) return; sQ.blur(); S.q = ''; sQ.value = ''; side.hidden = true; }
  document.addEventListener('mousemove', (e) => {
    if (reader.hidden) return;
    if (side.hidden) {
      const inBar = e.target.closest && e.target.closest('#topBar, #bottomBar');
      const at = e.clientX <= 12 && !e.buttons && !inBar && !R.sel && !panelsOpen();
      if (at && !inT) inT = setTimeout(() => { inT = 0; sideShow(); }, 120);  // 通りすぎただけでは出さない
      else if (!at && inT) { clearTimeout(inT); inT = 0; }
      return;
    }
    const away = e.clientX > side.offsetWidth + 30 && document.activeElement !== sQ;
    if (away && !outT) outT = setTimeout(sideHide, 300);
    else if (!away && outT) { clearTimeout(outT); outT = 0; }
  });
  document.documentElement.addEventListener('mouseleave', () => { clearTimeout(inT); inT = 0; });
  stage.addEventListener('pointerdown', sideHide, true);
  new MutationObserver(() => { if (reader.hidden) sideHide(); }).observe(reader, { attributes: true, attributeFilter: ['hidden'] });

  // ---------- はじめに ----------
  (async () => {
    X.places = await D.places();
    X.sep = X.places.sep;
    const f = D.launchFile();  // ダブルクリックした本（または、前回開いたまま終えた本）
    let start = loadJson('bv_win_dir', null);
    if (start == null || (start !== PC && !(await D.exists(start)))) start = X.places.documents || PC;
    if (f) {
      await openPath(f.path);  // 前回の本の覚えは消してあるので、今のアプリはほかの本を開かない
    } else {
      await go(start);
      listEl.focus();
    }
  })();
})();
