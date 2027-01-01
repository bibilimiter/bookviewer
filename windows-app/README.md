# BookViewer Windows版

今のブラウザ版（リポジトリの一番上の index.html・app.js など）を、Windows で単独で動くアプリにしたものです（Electron）。
ブラウザ版のファイルは書きかえません。`build-web.js` が写して、写したものだけを直します（pdf.js をアプリの中から読む、`desktop.js` を足す）。

- 本棚のかわりに、エクスプローラー風の本を選ぶ画面（`src/desktop.js`・`src/desktop.css`。フォルダの中身は main.js の bv:list で読む）。本の id は `file:<フルパス>`
- 本を開いたまま閉じたら、次の起動でそのページ（ブラウザ版 v47 の bv_last をそのまま使う）
- エクスプローラーでダブルクリックした PDF・ZIP・CBZ・RAR・CBR を開く（`src/preload.js`・`src/desktop.js`）
- RAR を読む（`src/rar.js`・`src/rar-worker.js`。部品は node-unrar-js（MIT）と、その中の UnRAR（RAR を読むためだけに使う。RAR を作るソフトを作るのには使えない））
- 起動すると、この人の「プログラムから開く」に BookViewer を登録（HKCU、管理者不要）。はじめての起動でスタートメニューとデスクトップにショートカット

## 作り方

```
cd windows-app
npm install
npm run dist      # dist/BookViewer-Windows-<版>.zip と dist/win-unpacked/ ができる
npm start         # 試しに動かす
```

ブラウザ版を直したあとは、`npm run dist` で作りなおし、できた win-unpacked の中身を入れかえます。
インストーラー（NSIS）は Linux では wine が要るので使っていません（Windows で作るなら package.json の win.target に nsis を足せます）。
