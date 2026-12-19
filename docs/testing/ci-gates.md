# CI 与发布门禁职责

[文档索引](../README.md) · [发布手册](../release-runbook.md) · [来源授权](../release-source-policy.md)

## CI

向 main 提交 PR 时检查分支，普通分支推送不会再跑一遍。main 推送单独验证合入后的提交。同一 PR 或同一分支的后续运行会取消旧 CI，手动运行与推送互不取消。

Linux 验证成功后才调度 Windows。仅改动根目录 README、`docs/`、`promo/` 或 `.github/` 下的 Markdown 模板时跳过 Windows。手动运行执行完整检查。发布脚本按 `security/release-source-policy.json` 核对提交、运行次数和两个检查的成功状态。跳过、取消或缺失均不能授权发布。

| 任务 | 验证内容 |
| --- | --- |
| `verify` · Ubuntu | ESLint、Electron 类型检查、源资源体积、生产依赖与 Electron 锁文件审计、`npm test` |
| `desktop-build` · Windows | Next.js standalone 构建、Electron 解包目录、打包体积与许可证检查、桌面冒烟测试 |

`npm test` 自动编译 Electron 模块。用例覆盖歌词导入与双语编辑、翻译中断、历史记录恢复与隐私、写入失败、请求与 IPC 安全边界、发布授权和供应链校验。依赖审计另需访问 npm registry。

Windows 本地复现可依次执行以下命令。

```powershell
npm run desktop:pack
npm run desktop:packaged-assets-test -- --unpacked-only
node scripts/check-distribution-budgets.mjs --packaged
npm run desktop:smoke
```

冒烟测试在独立临时用户目录启动打包应用，使用固定歌曲响应，编辑双语歌词，正常关闭并重启，核对恢复内容，再导出和解码 PNG。无需安装独立 Chromium。视觉设计、焦点和动效可按变更范围人工验收。

## 正式发布

只有 main 推送在桌面验收成功后生成 `desktop-runtime-<run_id>-<attempt>` 制品，并为运行包和证明文件生成来源证明。只有推送版本标签或手动指定已有标签才会启动 Release，授权通过后才能构建安装包。

Release 只复用通过来源授权的同一 main 提交。运行包缺失或过期时重新构建，身份或内容校验失败时停止。安装与卸载、升级、最终依赖审计、SBOM、更新元数据、校验和与发布来源证明仍在 Release 中验证。操作流程见[发布手册](../release-runbook.md)。
