// Windows のシステムのアイコンをもらう
// ・ファイルの種類（PDF・ZIP など）：Electron の getFileIcon（その PC で関連付けたソフトのアイコンになる）
// ・フォルダ・ドライブ・デスクトップなど：Electron にはもらう方法がないので、PowerShell から Windows にたずねる
//   （時間がかかるので、もらった絵は icons.json にしまっておき、次からはそれを使う）
// もらえなかったものは返さない。画面では絵文字のまま出す
'use strict';
const { app, ipcMain } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE = path.join(app.getPath('userData'), 'icons.json');
const EXTS = ['.pdf', '.zip', '.cbz', '.rar', '.cbr'];

async function fileIcons() {
  const out = {};
  await Promise.all(EXTS.map(async (x) => {
    try {
      const img = await app.getFileIcon(path.join(app.getPath('temp'), 'book' + x), { size: 'normal' });
      if (!img.isEmpty()) out[x] = img.toDataURL();
    } catch (e) { }
  }));
  return out;
}

// 1行に「番号 タブ PNG（base64）」で返してもらう。場所の名前は環境変数で渡す（引用符や日本語でくずれないように）
const PS = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Drawing',
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class BvIcon {" +
  ' [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct FI { public IntPtr hIcon; public int iIcon; public uint attr; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string type; }' +
  ' [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct SI { public uint cb; public IntPtr hIcon; public int sys; public int i; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string path; }' +
  ' [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string p, uint a, ref FI s, uint cb, uint f);' +
  ' [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHGetStockIconInfo(int id, uint f, ref SI s);' +
  ' public static IntPtr Path(string p) { FI s = new FI(); SHGetFileInfo(p, 0, ref s, (uint)Marshal.SizeOf(typeof(FI)), 0x100); return s.hIcon; }' +
  ' public static IntPtr Stock(int id) { SI s = new SI(); s.cb = (uint)Marshal.SizeOf(typeof(SI)); SHGetStockIconInfo(id, 0x100, ref s); return s.hIcon; } }\'',
  '$n=0',
  "foreach($q in $env:BV_ICONS.Split('|')){ try { if($q.StartsWith('#')){$h=[BvIcon]::Stock([int]$q.Substring(1))}else{$h=[BvIcon]::Path($q)}" +
  " if($h -ne [IntPtr]::Zero){ $m=New-Object System.IO.MemoryStream; [System.Drawing.Icon]::FromHandle($h).ToBitmap().Save($m,[System.Drawing.Imaging.ImageFormat]::Png);" +
  " [Console]::Out.WriteLine([string]$n+[char]9+[Convert]::ToBase64String($m.ToArray())) } } catch {}; $n++ }",
].join('; ');

function shellIcons(places) {
  if (process.platform !== 'win32') return Promise.resolve({});
  // #3 は Windows の「フォルダ」、#94 は「PC」の決まったアイコン
  const want = [['dir', '#3'], ['pc', '#94']].concat(places.map((p) => ['p:' + p, p]));
  const key = os.release() + '|' + want.map((w) => w[1]).join('|');
  try { const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); if (c.key === key) return Promise.resolve(c.icons); } catch (e) { }
  return new Promise((ok) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', PS], {
      windowsHide: true, timeout: 20000, maxBuffer: 8 * 1048576, env: { ...process.env, BV_ICONS: want.map((w) => w[1]).join('|') },
    }, (err, stdout) => {
      const icons = parse(stdout, want);
      if (!err && Object.keys(icons).length === want.length) { try { fs.writeFileSync(CACHE, JSON.stringify({ key, icons })); } catch (e) { } }
      ok(icons);
    });
  });
}
function parse(text, want) {
  const icons = {};
  for (const l of String(text || '').split(/\r?\n/)) {
    const m = l.match(/^(\d+)\t([A-Za-z0-9+/=]+)$/);
    if (m && want[m[1]]) icons[want[m[1]][0]] = 'data:image/png;base64,' + m[2];
  }
  return icons;
}

ipcMain.handle('bv:fileIcons', fileIcons);
ipcMain.handle('bv:shellIcons', (e, places) => shellIcons(places));
module.exports = { PS, parse };
