# BookViewer Android版

今のアプリ（リポジトリの一番上の index.html・app.js など）をそのまま中に入れた Android アプリです。
ファイルアプリなどで PDF・ZIP・CBZ をタップしたときの「開くアプリ」に BookViewer が出ます。

- 今のアプリのファイルは書きかえません。`build-web.js` が写して、pdf.js を中に入れ、`src/android.js` を足します。
- 画面は WebView で `https://appassets.androidplatform.net/` から出します（本棚・読んだ位置はアプリの中に保存）。
- タップしたファイルは丸ごと読まず、`/open/番号` から要るところだけ読みます（`MainActivity.java`）。

## 作り方（Linux / Windows）

1. Android SDK（platforms;android-34、build-tools;34.0.0）を入れ、`local.properties` に `sdk.dir=...` を書く
2. 署名の鍵の場所とパスワードを `keystore.properties` に書く（**リポジトリに入れない**。`.gitignore` 済み）
   ```
   storeFile=/path/to/bookviewer-android.jks
   storePassword=...
   keyAlias=bookviewer
   keyPassword=...
   ```
   更新で上書きインストールするには、毎回同じ鍵が要ります。
3. ```
   npm install
   node build-web.js
   gradle assembleRelease
   ```
   → `app/build/outputs/apk/release/app-release.apk`

版を上げるときは `app/build.gradle` の `versionCode`（1つずつ増やす）と `versionName` を上げます。
