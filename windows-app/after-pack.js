// できた BookViewer.exe に、アイコンと名前を入れる（Linux でも作れるように、wine を使わずに入れる）
'use strict';
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

exports.default = async (ctx) => {
  if (ctx.electronPlatformName !== 'win32') return;
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const ver = ctx.packager.appInfo.version;
  const exeData = fs.readFileSync(exe);
  const pe = ResEdit.NtExecutable.from(exeData);
  const res = ResEdit.NtExecutableResource.from(pe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'build', 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const gid = groups.length ? groups[0].id : 1, glang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, glang, ico.icons.map((i) => i.data));
  const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = vis[0];
  const [a, b, c] = ver.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'BookViewer', ProductName: 'BookViewer', CompanyName: 'bibilimiter',
    OriginalFilename: 'BookViewer.exe', InternalName: 'BookViewer', LegalCopyright: '',
    FileVersion: ver, ProductVersion: ver,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  fs.writeFileSync(exe, Buffer.from(pe.generate()));
  console.log('アイコンと名前を入れました：' + exe);
};
