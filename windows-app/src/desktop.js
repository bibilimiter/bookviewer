// BookViewer Windows版だけで動く部分（今のアプリの app.js のあとに読む）
// ・ダブルクリックで開いた本を開く（本のフォルダの中の本なら、本棚の本として開くので、読んだ位置・しおりも同じ）
'use strict';
(() => {
  const D = window.bvDesktop;
  if (!D) return;
  const info = D.info();

  // 本棚の下の版の表示に「Windows版」を足す
  const baseVer = updateVer;
  window.updateVer = function () { baseVer(); $('ver').textContent += '（Windows版 ' + info.version + '）'; };
  updateVer();

  const f = D.launchFile();
  if (!f) return;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  (async () => {
    // 本棚ができるのを待つ（本のフォルダがあれば、その中を見終わるまで）
    const t0 = Date.now();
    while (!LIB.items && Date.now() - t0 < 30000) await wait(100);
    if (R.open || SET.open || (window.LISTEN && LISTEN.isOpen())) return;

    // 本のフォルダの中の本か調べる（同じなら本棚の本として開く）
    const full = f.path.replace(/\\/g, '/').toLowerCase();
    let it = null;
    if (DIR.handle) {
      const root = ('/' + DIR.handle.name + '/').toLowerCase();
      it = DIR.items.find((x) => full.endsWith(root + x.id.slice(4).toLowerCase())) || null;
    }
    if (!it) {
      const type = /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/zip';
      it = {
        id: 'file:' + f.path, src: 'dir', title: baseName(f.name), folder: '', kind: kindOf(f.name), size: f.size, mtime: f.mtime,
        handle: { kind: 'file', name: f.name, getFile: async () => new File([await D.readFile(f.path)], f.name, { type, lastModified: f.mtime }) },
      };
    }
    try { await openItem(it); } catch (e) { alert('開けませんでした：' + errText(e)); }
  })();
})();
