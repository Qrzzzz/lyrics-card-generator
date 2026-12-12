# 开发指南

[English](./development.en.md) · [文档索引](./README.md) · [桌面版维护](./desktop.md)

本文是 Lyrics Card Generator 的简体中文开发入口，适用于简体中文与繁体中文 README。命令以仓库根目录为工作目录；`package.json` 是脚本名称的最终依据。

## 环境要求

- Git。
- Node.js 22（与 CI 和发布工作流一致），以及随 Node.js 安装的 npm。
- Windows 10/11 x64：构建和验证 Windows 桌面制品时必需。Web 与大多数纯 Node.js 测试也可在其他系统运行，但不代表桌面制品已通过验证。

项目不依赖仓库级 `.env` 文件。AI 服务的 Base URL、模型与 API Key 由应用设置管理，请勿将真实密钥写入源码、测试夹具、日志或提交内容。

## 获取代码与安装依赖

```bash
git clone https://github.com/Qrzzzz/lyrics-card-generator.git
cd lyrics-card-generator
npm ci
```

在已有工作区主动调整依赖时可使用 `npm install`；普通拉取、CI 复现和干净验证优先使用 `npm ci`，以严格遵循 `package-lock.json`。

## 启动开发环境

### 桌面渲染层开发服务

```bash
npm run dev
```

默认访问 `http://localhost:3000`。如果 `.next` 缓存疑似损坏，可运行：

```bash
node scripts/clean-next-cache.mjs
npm run dev
```


### Electron 桌面界面

```bash
npm run desktop:dev
```

启动器会为当前工作区分配一个可用的 `127.0.0.1` 端口，同时启动 Next.js 与 Electron，并在桌面窗口退出时清理子进程。不要另行硬编码开发端口。

### Canonical origin 与反向代理

任何提供 mutation API 的运行时都必须确定唯一的浏览器 canonical origin。受支持的浏览器开发与 Electron 启动器会自动注入该值。production standalone 在执行 `npm run start` 前必须把 `LYRICS_CARD_APP_ORIGIN` 设为精确的 HTTP(S) origin；若缺失，mutation routes 会 fail-closed，并返回 HTTP 503 与 `app_origin_configuration_error`。

Canonical 值只能包含协议、主机与必要的非默认端口：应写作 `https://lyrics.example.com`，不能带末尾斜杠、路径、凭据、显式 `:443` 或非规范 IP 写法。直接部署时不设置 `LYRICS_CARD_TRUST_PROXY`，或将其设为 `0`。客户端提交的 `Host`、`X-Forwarded-Host` 与 `X-Forwarded-Proto` 永远不能决定 canonical origin。

只有反向代理是后端唯一入口时，才能设置 `LYRICS_CARD_TRUST_PROXY=1`。代理必须覆盖而不是追加 `X-Forwarded-Host` 与 `X-Forwarded-Proto`，且每个头只传一个 canonical 值。转交的协议与主机必须精确还原预先配置的 `LYRICS_CARD_APP_ORIGIN`；缺失、多值、替代写法或不匹配都会被拒绝。若 Next 后端仍可被直接访问，不得启用此模式。

代理终止 TLS 的 production 部署 PowerShell 示例：

```powershell
npm run build
$env:LYRICS_CARD_APP_ORIGIN = "https://lyrics.example.com"
$env:LYRICS_CARD_TRUST_PROXY = "1"
npm run start
```

这两个变量只控制应用 mutation origin。AI provider Base URL 策略保持独立，仍在应用设置中配置。

## 仓库结构

| 路径 | 作用 |
| --- | --- |
| `app/` | Next.js 页面、布局与本地 API 路由 |
| `components/` | 编辑器、预览、设置与共享 React 组件 |
| `lib/` | 文档事务、解析器、导出、安全请求、布局与样式核心逻辑 |
| `electron/` | Electron 主进程、预加载、IPC、安全边界与桌面持久化 |
| `config/` | 专项 TypeScript 配置 |
| `scripts/` | 构建、回归、审计、制品检查与维护脚本 |
| `public/` | 应用图标、字体及许可等运行时静态资源 |
| `docs/` | 开发、维护、安全、测试和发布说明 |

## 日常验证

```bash
npm run lint
npm test
```

`npm test` 会先构建 Electron 模块。涉及桌面导入、编辑、草稿恢复或导出时，运行 `npm run desktop:pack` 和 `npm run desktop:smoke`。依赖审计、打包资源与发布验证见 [CI 与发布门禁职责](./testing/ci-gates.md)。

### AI 流结束与事务提交

桌面主进程与 Next 客户端共用 `shared/ai-stream.ts`。流正常结束的规则为：收到 `[DONE]`，或收到 `choices[0].finish_reason: "stop"` 后干净 EOF。`stop` 本身不会提前停止读取，因此其后的错误事件仍会导致失败；额外的 usage 事件不影响成功。

顶层非空 `error`、SSE `event: error` 或 `finish_reason: "error"` 立即以固定 `provider_error` 拒绝，不透传上游错误码或诊断。没有正常终态的 EOF、无法解析的数据事件，以及 `length`、`content_filter`、工具调用或未知结束原因均以 `stream_incomplete` 拒绝，后来的内容或 `[DONE]` 不能覆盖失败。`[DONE]` 作为传输结束标记仍会取消未读取的尾部。

只有成功结束的流才能进入结构化译文终态校验和提交；空结果仍失败。失败恢复原译文，取消及文档或请求代次变化由现有事务控制器隔离。`npm test` 检查成功提交、中断和取消后的译文。

## Windows 桌面构建

```bash
npm run desktop:pack
```

该命令依次执行类型检查、Next.js 构建、桌面分发目录整理，并由 electron-builder 生成可检查的 `release/win-unpacked/`。

```bash
npm run desktop:build
```

该命令只生成 Windows x64 NSIS Setup：`release/Lyrics.Card.Generator.Setup.<version>.exe`。从 v6.2.2 起不再生成免安装版本。中间目录包括：

- `.next/standalone/`：Next.js standalone 原始输出。
- `dist-desktop/server/`：清理后的随包本地服务。
- `dist-desktop/app/`：最小 Electron 应用与打包清单。
- `release/`：最终或可检查的 Windows 制品。

打包和发布验收见[桌面版维护指南](./desktop.md)。

## 提交与 PR 检查清单

1. 保持改动范围单一，不顺带修改版本号或发布说明。
2. 运行与改动范围匹配的验证，并记录未运行的高成本或平台专属门禁。
3. 检查 `git diff --check`、文档链接、生成文件和敏感信息。
4. PR 正文说明改动、验证结果及尚需 CI/Windows 执行的项目。
