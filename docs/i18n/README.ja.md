<div align="center">

# 🎧 Lyrics Card Generator

### 共有に使える高品質な歌詞カードを生成

**Spotify / Apple Music / NetEase Cloud Music / QQ Music · Windows デスクトップアプリ · 高解像度 PNG / WebP / JPG 書き出し · 多言語ドキュメント**

<p>
  <strong>言語</strong><br/>
  <a href="../../README.md">简体中文</a> ·
  <a href="./README.zh-TW.md">繁體中文</a> ·
  <a href="./README.en.md">English</a> ·
  <a href="./README.fr.md">Français</a> ·
  <strong>日本語</strong> ·
  <a href="./README.es.md">Español</a>
</p>

<p>
  <strong>ナビゲーション</strong><br/>
  <a href="https://github.com/Qrzzzz/lyrics-card-generator/releases/latest">最新版をダウンロード</a> ·
  <a href="../releases/v6.10.9.ja.md">リリースノート</a> ·
  <a href="#主な機能">主な機能</a> ·
  <a href="../development.en.md">ローカル開発</a> ·
  <a href="../../LICENSE">ライセンス</a>
</p>

![Platform](https://img.shields.io/badge/Platform-Windows%20Desktop-111827)
![Stack](https://img.shields.io/badge/Stack-Next.js%20%2B%20React%20%2B%20TypeScript-0F766E)
![Desktop](https://img.shields.io/badge/Desktop-Electron-1D4ED8)
![Output](https://img.shields.io/badge/Output-PNG%20%2F%20WebP%20%2F%20JPG-FF5722)
![Docs](https://img.shields.io/badge/Docs-6%20Languages-7C3AED)
![Release](https://img.shields.io/github/v/release/Qrzzzz/lyrics-card-generator?include_prereleases)

</div>

---

<details>
<summary><strong>🖥️ アプリ画面</strong></summary>

<table>
  <tr>
    <td align="center" valign="top"><img src="../readme-assets/screenshots/step-3.ja.webp" alt="日本語インターフェースのステップ3レイアウト設定と歌詞カードのライブプレビュー" width="100%" /><br/><sub><b>ステップ 3：レイアウト · アルバムカバーから抽出したダイナミックカラー</b></sub></td>
  </tr>
</table>

</details>

<details>
<summary><strong>✨ 生成例</strong></summary>

<table>
  <tr>
    <td width="50%" align="center" valign="top"><sub><b>翻訳なし · 日本語</b></sub><br/><img src="../readme-assets/cards/ja.single.webp" alt="翻訳なしの日本語歌詞カード" width="100%" /></td>
    <td width="50%" align="center" valign="top"><sub><b>翻訳あり · 英語原文 + 日本語訳</b></sub><br/><img src="../readme-assets/cards/ja.bilingual.webp" alt="英語原文と日本語訳を組み合わせた歌詞カード" width="100%" /></td>
  </tr>
</table>

どちらもアプリから直接書き出した画像です。キャンバスは幅・高さともに自動、行間は 1.7 に設定しています。

</details>

<img
  align="right"
  src="../../public/app-icon.png"
  alt="Lyrics Card Generator icon"
  width="200"
/>

歌詞共有カードを作成する Windows デスクトップアプリです。
曲リンクを貼り付けるか情報を手入力し、歌詞、翻訳、カバー、見た目を編集して、高解像度の PNG、WebP、JPG として書き出せます。

## 📦 ダウンロードとインストール



* Windows x64 インストーラー：`Lyrics.Card.Generator.Setup.6.10.9.exe`

v6.2.2 以降、配布するデスクトップパッケージは Windows x64 Setup のみです。

> 現在のビルドはコード署名されていません。Windows が SmartScreen 警告を表示する場合があります。これは未署名の個人アプリでは一般的です。

### v6.10.9 · リリースノート

**2026-12-08**

compactChrome 時にステップバーが 6 列固定となり useBalancedStepperLayout が無効化される問題を修正し、計測スタイルも統一しました。エディタ上部と設定画面のグローバルコマンド入口の名称・スタイルを統一し、サイドバーの重複検索ボタンと Ctrl+K の競合を解消。別ステップからの区切り挿入は 1 行目を即座に変更せずツール位置へ案内するよう改善し、翻訳オン／オフ切り替え時の元に戻す履歴も保持します。インストゥルメンタル時の歌詞タブに説明と歌詞モードへの復帰ボタンを追加し、6 言語のローカル音声説明への M4A 追記および歌詞取得の無効理由表示も整備しました。

[简体中文](../releases/v6.10.9.zh-CN.md) · [繁體中文](../releases/v6.10.9.zh-TW.md) · [English](../releases/v6.10.9.en.md) · [Français](../releases/v6.10.9.fr.md) · [日本語](../releases/v6.10.9.ja.md) · [Español](../releases/v6.10.9.es.md)

<a id="主な機能"></a>

## ✨ 主な機能

### 🎨 画像生成とキャンバスレイアウト

* 高品質な歌詞共有画像を生成
* 縦向きのサイズモードと、歌詞領域幅・要求高さを自動または手動で設定できる自由比率の横向きカード
* カバー／曲情報の左列と歌詞専用の右列を実コンテンツから求解し、歌詞やカバーを切り抜かない横向きレイアウト
* 縦向きカスタムキャンバスで実測に基づく自動幅と自動高さ
* 高解像度 PNG、WebP、JPG 書き出し
* 高品質 PNG をシステムのクリップボードへ直接コピー

### 📝 歌詞のレイアウトと翻訳

* 原文歌詞と翻訳のレイアウト
* 原文または翻訳の列で選択した範囲だけを残し、元に戻す／やり直しに対応
* 簡体字中国語、繁体字中国語、英語、フランス語、日本語、スペイン語の目標言語検出による原文 / 翻訳の自動分割
* OpenAI 互換 Chat Completions API を使う AI 歌詞翻訳。プロバイダー URL、モデル、API キー、6 件の既定プリセット、最大 2 件のカスタムプリセット、Reasoning、ストリーミング出力を設定可能

### 🎵 曲検索、音楽リンクとローカルファイル解析

* NetEase Cloud Music で曲名、アーティスト、アルバムを検索し、選択した結果から楽曲情報と歌詞を取り込めます
* Spotify、Apple Music、NetEase Cloud Music、QQ Music のリンク解析
* ローカル MP3 / FLAC / M4A からタイトル、アーティスト、アルバム、カバー、埋め込み歌詞を解析

### ✍️ 手動編集と素材アップロード

* 曲名、アーティスト、カバー、歌詞の手動編集
* ローカルカバーのアップロード

### 🌈 ビジュアルスタイルとブランド情報

* カバーから色を抽出してグラデーション背景を生成
* アプリ画面はアルバム動的カラー、ダーク、ライト、ダークアクリル、ライトアクリルの 5 つの外観モードに対応
* 共有者署名とプロジェクト署名

### 🔤 フォントと多言語インターフェース

* 源ノ角ゴシック / 源ノ明朝 / Mona Sans の構成、CJK / 欧文フォントの個別選択、システムフォント選択画面、実際の歌詞によるプレビュー
* 簡体字中国語、繁体字中国語、英語、フランス語、日本語、スペイン語インターフェース

### 🚀 バージョンアップデート

* GitHub Releases によるアップデート確認

### 🪟 Windows デスクトップ版

* Electron が Next.js の画面とローカル API をまとめます。EXE は同梱サービスを `127.0.0.1` の動的ポートで起動するため、利用者による Node.js の導入は不要です
* オフライン起動では、手動編集、ローカルカバー、ローカル MP3 / FLAC / M4A 解析、スタイル調整、PNG / WebP / JPG 書き出しを利用できます
* 音楽サービスのリンク、NetEase Cloud Music 検索、リモートのカバーと歌詞、AI 翻訳、GitHub の更新確認にはネットワーク接続が必要です
* 保守担当者向け情報は[デスクトップ保守ガイド](../desktop.md)と[英語の開発ガイド](../development.en.md)にあります

## 🙏 謝辞

[Apple Music](https://music.apple.com/) に感謝します。このプロジェクトの色鮮やかなグラデーション、流れる光の背景美学、そして初期の歌詞カードレイアウトの方向性は、Apple Music のビジュアル体験から着想を得ています。本プロジェクトは Apple Music と関係がなく、Apple Music の公式見解を代表するものでもありません。

[源ノ角ゴシック](https://github.com/adobe-fonts/source-han-sans)、[源ノ明朝](https://github.com/adobe-fonts/source-han-serif)、[Mona Sans](https://github.com/github/mona-sans) に感謝します。歌詞、楽曲情報、クレジットに、読みやすく個性のある書体を提供してくれています。

[OpenAI Codex](https://openai.com/codex/) に感謝します。多くの断片的なアイデアを、実行可能なコード、デスクトップ版のビルドフロー、実際の機能へと変換してくれました。

[ChatGPT 6 Astra](https://chatgpt.com/) に感謝します。開発過程での問題特定、方案設計、修正レビュー、受け入れ確認を支援しました。

[ReactBits](https://www.reactbits.dev/) に感謝します。Spark Cursor などのモーションを含む、さまざまな UI アイデアの着想を提供してくれました。

ボタンとスイッチのデザインの参考となった [SaltUI](https://github.com/Moriafly/SaltUI) と作者 [Moriafly](https://github.com/Moriafly) に感謝します。React/CSS で本アプリのテーマと操作に合わせて調整し、入力欄とスライダーは従来のままです。[Apache-2.0 ライセンス](../../public/licenses/LICENSE-SaltUI.txt)と[第三者表示](../../public/licenses/THIRD-PARTY-NOTICES.txt)をご確認ください。

[Rangerov](https://github.com/rangerov0716) に感謝します。このプロジェクトへの関心と意見に感謝します。

[V0idream](https://github.com/V0idream) によるコード軽量化の提案に感謝します。[`v1.1.0`](https://github.com/Qrzzzz/lyrics-card-generator/releases/tag/v1.1.0) では、それに基づく関連最適化を実施済みです。

以下の楽曲とそのクリエイターに感謝します。これらはプロジェクトのサンプルとして、異なる言語、フォント、翻訳の長さ、レイアウトのリズムにおける歌詞カードの表示効果の検証に役立ちました。

<details>
<summary>サンプル楽曲を展開</summary>

| 楽曲 | アルバム | アーティスト |
| --- | --- | --- |
| 《opposite》 | *emails i can't send fwd:* | [Sabrina Carpenter](https://www.sabrinacarpenter.com/) |
| 《勇者》 | *THE BOOK 3* | [YOASOBI](https://www.yoasobi-music.jp/) |
| 《光辉岁月》 | *命运派对* | [Beyond](https://music.apple.com/cn/artist/beyond/79668659) |
| 《Opalite》 | *The Life of a Showgirl* | [Taylor Swift](https://www.taylorswift.com/) |
| 《honeybee》 | *you seem pretty sad for a girl so in love* | [Olivia Rodrigo](https://www.oliviarodrigo.com/) |
| 《Lies》 | *Always - EP* | [BIGBANG](https://ygfamily.com/en/artists/bigbang/discography) |

</details>

また、これらのオープンソースプロジェクトとそのメンテナーにも感謝します：[Next.js](https://nextjs.org/)、[React](https://react.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Tailwind CSS](https://tailwindcss.com/)、[Electron](https://www.electronjs.org/)、[electron-builder](https://www.electron.build/)、[html-to-image](https://github.com/bubkoo/html-to-image)、[Framer Motion](https://motion.dev/)、[Lucide React](https://lucide.dev/)、[Cheerio](https://cheerio.js.org/)、[Zod](https://zod.dev/)、そして現代的なフロントエンドエコシステムを構成する多くのツールチェーン。これらの基盤がなければ、このプロジェクトは現在の形では存在していません。

## 📄 ライセンス

このプロジェクトは、従来のオープンソースライセンスではなく、独自の Source Available License の下で公開されています。

個人、非商用、教育、評価目的でソースコードを閲覧、ダウンロード、実行し、個人的に改変できます。商用利用、再配布、再パッケージング、公開された改変版、または本プロジェクトを基にした競合製品には、権利者からの事前の書面許可が必要です。

同梱の[源ノ角ゴシック](../../public/fonts/LICENSE-SourceHanSans.txt)、[源ノ明朝](../../public/fonts/LICENSE-SourceHanSerif.txt)、[Mona Sans](../../public/fonts/LICENSE-MonaSans.txt)には、それぞれ SIL Open Font License 1.1 が適用され、本プロジェクト独自のライセンス制限は適用されません。その他の第三者コンポーネントには各自のライセンスが適用されます。[LICENSE](../../LICENSE) と[第三者に関する通知](../../public/licenses/THIRD-PARTY-NOTICES.txt)をご覧ください。
