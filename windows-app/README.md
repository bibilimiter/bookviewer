# BookViewer Windows版

今のブラウザ版（リポジトリの一番上の index.html・app.js など）を、Windows で単独で動くアプリにしたものです（Electron）。
ブラウザ版のファイルは書きかえません。`build-web.js` が写して、写したものだけを直します（pdf.js をアプリの中から読む、`desktop.js` を足す）。

- 起動時の「読みこむ」・フォルダの許可なし（`src/main.js` の setPermissionCheckHandler で、自分で選んだフォルダを読むのを許す）
- 本を開いたまま閉じたら、次の起動でそのページ（ブラウザ版 v47 の bv_last をそのまま使う）
- エクスプローラーでダブルクリックした PDF・ZIP・CBZ を開く（`src/preload.js`・`src/desktop.js`）。本棚のフォルダの中の本なら本棚の本として開く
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
