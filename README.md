<div align="center">

# 🎧 Lyrics Card Generator

### 生成可用于分享的高质感歌词分享卡片

**Spotify / Apple Music / 网易云音乐 / QQ 音乐 · Windows 桌面应用 · 高清 PNG / WebP / JPG 导出 · 多语言文档**

<p>
  <strong>语言</strong><br/>
  <strong>简体中文</strong> ·
  <a href="./docs/i18n/README.zh-TW.md">繁體中文</a> ·
  <a href="./docs/i18n/README.en.md">English</a> ·
  <a href="./docs/i18n/README.fr.md">Français</a> ·
  <a href="./docs/i18n/README.ja.md">日本語</a> ·
  <a href="./docs/i18n/README.es.md">Español</a>
</p>

<p>
  <strong>导航</strong><br/>
  <a href="https://github.com/Qrzzzz/lyrics-card-generator/releases/latest">下载最新版</a> ·
  <a href="./docs/releases/v6.10.9.zh-CN.md">发布说明</a> ·
  <a href="./docs/desktop.md">桌面维护文档</a> ·
  <a href="#主要功能">主要功能</a> ·
  <a href="./docs/development.zh-CN.md">本地开发</a> ·
  <a href="./LICENSE">许可证</a>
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
<summary><strong>🖥️ 软件界面</strong></summary>

<table>
  <tr>
    <td align="center" valign="top"><img src="./docs/readme-assets/screenshots/step-3.zh-CN.webp" alt="中文界面的第三步布局设置与歌词卡片实时预览" width="100%" /><br/><sub><b>第三步：布局 · 专辑封面动态取色</b></sub></td>
  </tr>
</table>

</details>

<details>
<summary><strong>✨ 成品示例</strong></summary>

<table>
  <tr>
    <td width="50%" align="center" valign="top"><sub><b>无翻译 · 中文</b></sub><br/><img src="./docs/readme-assets/cards/zh-CN.single.webp" alt="中文单语歌词卡片成品" width="100%" /></td>
    <td width="50%" align="center" valign="top"><sub><b>有翻译 · 英文原文 + 中文译文</b></sub><br/><img src="./docs/readme-assets/cards/zh-CN.bilingual.webp" alt="英文原文与中文翻译歌词卡片成品" width="100%" /></td>
  </tr>
</table>

两张图片均由应用直接导出；画布采用自动宽度、自动高度，行高为 1.7。

</details>

<img
  align="right"
  src="./public/app-icon.png"
  alt="Lyrics Card Generator icon"
  width="200"
/>

## 📦 下载与安装



* Windows x64 安装版：`Lyrics.Card.Generator.Setup.6.10.9.exe`

从 v6.2.2 起只提供 Windows x64 Setup 安装包。

> 当前版本未进行代码签名。Windows 可能显示 SmartScreen 提示，这是未签名个人应用常见现象。

### v6.10.9 · 发布说明

**2026-12-08**

修复步骤条在 compactChrome 下强制锁死 6 列的问题，使自适应换行与测量基准恢复一致；统一编辑器顶栏与设置页的全局命令入口命名与样式，移除歌词侧栏重复搜索按钮并消除 Ctrl+K 快捷键冲突；优化跨步“前往歌词插入分隔符”为定位工具而非直接改写第 1 行；保留切换“启用翻译”时的撤销/重做历史；为纯音乐模式的歌词页补充说明与一键切回歌词模式按钮；同步补齐六语言本地音频 M4A 格式说明与无音乐链接时“获取歌词”的禁用原因提示。

[简体中文](./docs/releases/v6.10.9.zh-CN.md) · [繁體中文](./docs/releases/v6.10.9.zh-TW.md) · [English](./docs/releases/v6.10.9.en.md) · [Français](./docs/releases/v6.10.9.fr.md) · [日本語](./docs/releases/v6.10.9.ja.md) · [Español](./docs/releases/v6.10.9.es.md)

<a id="主要功能"></a>

## ✨ 主要功能

### 🎨 图片生成与画布布局

* 生成高质感歌词分享图片
* 支持竖版尺寸模式，以及自动或手动歌词区域宽度与请求高度的自由比例横版
* 横版按真实内容求解封面／歌曲信息左列与歌词右列，不裁切歌词或封面
* 竖版自定义尺寸支持基于真实 DOM 测量的自动宽度与自动高度
* 支持导出高清 PNG、WebP 和 JPG 图片
* 支持将高质量 PNG 成品直接复制到系统剪贴板

### 📝 歌词排版与翻译

* 支持歌词原文与翻译并排排版
* 支持仅保留原文或译文栏中的精确选区，并可撤销／重做
* 支持按当前界面语言拆分原文 / 译文，包括简体中文、繁体中文、英文、法语、日语、西班牙语目标译文
* 支持兼容 OpenAI Chat Completions 的 AI 歌词翻译，可配置厂商 Base URL、模型、API Key、6 个默认预设、最多 2 个自定义预设、Reasoning 和流式输出

### 🎵 歌曲搜索、音乐链接与本地文件解析

* 支持通过网易云音乐搜索歌名、歌手或专辑，并从候选结果导入歌曲信息与歌词
* 支持 Spotify、Apple Music、网易云音乐、QQ 音乐链接解析
* 支持本地 MP3 / FLAC / M4A 元数据解析，尝试读取标题、艺人、专辑、封面和内嵌歌词

### ✍️ 手动编辑与素材上传

* 支持手动填写歌曲名、艺人、封面和歌词
* 支持本地封面上传

### 🌈 视觉样式与品牌信息

* 支持从封面提取色彩并生成渐变背景
* 软件界面支持专辑封面动态取色、深色、浅色、深色亚克力和浅色亚克力五种外观模式
* 支持分享者署名与项目署名

### 🔤 字体与多语言界面

* 支持思源黑体 / 思源宋体 / Mona Sans三套字体方案、自定义中日韩 / 西文字体、系统字体选择弹窗与真实歌词字体预览
* 支持简体中文 / 繁體中文 / English / Français / 日本語 / Español 界面切换

### 🚀 版本更新

* 支持从 GitHub Releases 检查新版本

### 🪟 Windows 桌面版

* 通过 Electron 封装 Next.js 界面与本地 API；启动 EXE 时会在 `127.0.0.1` 的动态端口运行随包附带的本地服务，无需用户安装 Node.js
* 支持离线启动；手动编辑、本地封面、本地 MP3 / FLAC / M4A 解析、样式调整与 PNG / WebP / JPG 导出均可离线使用
* 音乐平台链接、网易云音乐搜索、远程封面与歌词、AI 翻译及 GitHub 更新检查需要联网
* 维护者可查看[桌面维护文档](./docs/desktop.md)；环境搭建、测试与打包命令见[开发指南](./docs/development.zh-CN.md)

## 🙏 致谢

感谢 [Apple Music](https://music.apple.com/)。这个项目的彩色渐变、流光背景审美，以及早期歌词卡片排版方向，受到 Apple Music 视觉体验的启发。本项目与 Apple Music 没有关联，也不代表 Apple Music 官方立场。

感谢 [思源黑体](https://github.com/adobe-fonts/source-han-sans)、[思源宋体](https://github.com/adobe-fonts/source-han-serif) 和 [Mona Sans](https://github.com/github/mona-sans)。它们为歌词正文、歌曲信息和页脚提供了清晰且各具特色的字体支持。

感谢 [OpenAI Codex](https://openai.com/codex/)。它把许多零散想法转化为可运行的代码、桌面版构建流程和实际功能。

感谢 [ChatGPT 6 Astra](https://chatgpt.com/) 在开发过程中进行问题定位、方案设计、修复复核和验收检查。

感谢 [ReactBits](https://www.reactbits.dev/) 提供的多种 UI 创意，包括 Spark Cursor 等动效灵感。

感谢 [SaltUI](https://github.com/Moriafly/SaltUI) 及作者 [Moriafly](https://github.com/Moriafly) 提供的按钮与开关设计参考。本项目使用 React/CSS 适配现有主题与交互，输入框和滑块保留原样；相关归属与许可见 [Apache-2.0 许可证](./public/licenses/LICENSE-SaltUI.txt)及[第三方声明](./public/licenses/THIRD-PARTY-NOTICES.txt)。

感谢 [Rangerov](https://github.com/rangerov0716) 对此项目的关注和提出意见。

感谢 [V0idream](https://github.com/V0idream) 提出的代码瘦身建议，[`v1.1.0`](https://github.com/Qrzzzz/lyrics-card-generator/releases/tag/v1.1.0) 已据此进行了相关优化。

感谢以下歌曲及其创作者。它们作为项目样例，帮助验证歌词卡片在不同语言、字体、翻译长度和排版节奏下的显示效果。

<details>
<summary>展开查看歌曲样例</summary>

| 歌曲         | 专辑                         | 艺术家                                                    |
| ---------- | -------------------------- | ------------------------------------------------------ |
| 《opposite》 | *emails i can't send fwd:* | [Sabrina Carpenter](https://www.sabrinacarpenter.com/) |
| 《勇者》       | *THE BOOK 3*               | [YOASOBI](https://www.yoasobi-music.jp/)               |
| 《光辉岁月》    | *命运派对*                   | [Beyond](https://music.apple.com/cn/artist/beyond/79668659) |
| 《Opalite》 | *The Life of a Showgirl* | [Taylor Swift](https://www.taylorswift.com/)                |
| 《honeybee》 | *you seem pretty sad for a girl so in love* | [Olivia Rodrigo](https://www.oliviarodrigo.com/) |
| 《Lies》 | *Always - EP* | [BIGBANG](https://ygfamily.com/en/artists/bigbang/discography) |

</details>

也感谢这些开源项目及其维护者：[Next.js](https://nextjs.org/)、[React](https://react.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Tailwind CSS](https://tailwindcss.com/)、[Electron](https://www.electronjs.org/)、[electron-builder](https://www.electron.build/)、[html-to-image](https://github.com/bubkoo/html-to-image)、[Framer Motion](https://motion.dev/)、[Lucide React](https://lucide.dev/)、[Cheerio](https://cheerio.js.org/)、[Zod](https://zod.dev/)，以及构成现代前端生态的众多工具链。没有这些基础设施，这个项目不会以现在的形态出现。

## 📄 许可证

本项目采用自定义 Source Available License，而不是传统开源许可证。

你可以为了个人、非商业、学习、评估目的查看、下载、运行源码，并进行仅限个人使用的私下修改。未经作者书面许可，不得商用、再分发、重新打包、公开发布修改版，或基于本项目制作竞争性产品。

内置的[思源黑体](./public/fonts/LICENSE-SourceHanSans.txt)、[思源宋体](./public/fonts/LICENSE-SourceHanSerif.txt)和[Mona Sans](./public/fonts/LICENSE-MonaSans.txt)分别遵循 SIL Open Font License 1.1，不适用本项目的专有许可限制。其他第三方组件遵循各自许可证；详情见 [LICENSE](./LICENSE) 与[第三方声明](./public/licenses/THIRD-PARTY-NOTICES.txt)。
