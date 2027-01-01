// RAR（.rar・.cbr）を読む係。1つの RAR につき1つ、画面とは別に動く（ほどいている間も画面が止まらないように）
// ほどいたファイルは、一時フォルダに「中での順番」の名前で置く（RAR の中の名前はファイルの場所に使わない）
'use strict';
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { createExtractorFromFile } = require('node-unrar-js');
const { file, dir } = workerData;

const MSG = {
  ERAR_NO_MEMORY: 'メモリーが足りず、この RAR を開けません',
  ERAR_BAD_DATA: 'RAR がこわれているようです',
  ERAR_BAD_ARCHIVE: 'RAR がこわれているようです',
  ERAR_EREAD: 'RAR がこわれているか、途中までしかないようです',
  ERAR_UNKNOWN_FORMAT: 'この RAR の形式には対応していません',
  ERAR_EWRITE: '一時的な置き場所に書けませんでした（C ドライブの空きを確かめてください）',
  ERAR_ECREATE: '一時的な置き場所に書けませんでした（C ドライブの空きを確かめてください）',
  ERAR_MISSING_PASSWORD: 'パスワードのかかった RAR には対応していません',
  ERAR_BAD_PASSWORD: 'パスワードのかかった RAR には対応していません',
};
const jp = (e) => MSG[e && e.reason] || 'RAR を読めませんでした（' + ((e && (e.reason || e.message)) || e) + '）';

let ex = null, solid = false, count = 0;
let it = null, pos = 0, want = -1, cur = -1;  // it：ほどいている途中、pos：次に見るファイルの順番
const out = (i) => path.join(dir, String(i));

async function list() {
  ex = await createExtractorFromFile({ filepath: file, targetPath: dir, filenameTransform: () => cur + '.part' });
  const r = ex.getFileList();
  const all = [...r.fileHeaders];
  if (r.arcHeader.flags.volume) throw new Error('いくつかに分けて作られた RAR（part1・part2 など）は開けません。1つにまとめた RAR か ZIP にしてください');
  solid = r.arcHeader.flags.solid; count = all.length;
  return all.map((h, idx) => ({ idx, name: h.name.replace(/\\/g, '/'), usize: h.unpSize, csize: h.packSize, method: 0, flags: h.flags.encrypted ? 1 : 0, dir: h.flags.directory })).filter((e) => !e.dir);
}
function restart() {
  if (it) try { it.return(); } catch (e) { }
  if (ex._archive) try { ex.closeArc(); } catch (e) { }
  pos = 0;
  // まとめて縮めた RAR（ソリッド）は前から順にしかほどけないので、通ったものは全部置いておく。ふつうの RAR は、要るものだけほどく
  it = ex.extract({ files: () => { cur = pos++; return solid || cur === want; } }).files;
}
function get(i) {
  if (!(i >= 0 && i < count)) throw new Error('RAR の中に見つかりません');
  if (fs.existsSync(out(i))) return;
  want = i;
  try {
    if (!it || pos > i) restart();
    for (;;) {
      const r = it.next();
      if (r.done) { it = null; throw new Error('RAR の中に見つかりません'); }
      const p = out(cur) + '.part';  // 最後までほどけたものだけ、本当の名前にする
      if (!r.value.fileHeader.flags.directory) { if (fs.existsSync(p)) fs.renameSync(p, out(cur)); else fs.writeFileSync(out(cur), ''); }
      if (cur === i) return;
    }
  } catch (e) { it = null; throw e; }
}

const ready = list();
ready.catch(() => { });
parentPort.on('message', async ({ id, idx }) => {
  try {
    const entries = await ready;
    if (idx == null) { parentPort.postMessage({ id, value: entries }); return; }
    get(idx);
    parentPort.postMessage({ id, value: { path: out(idx), size: fs.statSync(out(idx)).size } });
  } catch (e) { parentPort.postMessage({ id, error: e.reason || !/[ぁ-ん]/.test(e.message || '') ? jp(e) : e.message }); }
});
