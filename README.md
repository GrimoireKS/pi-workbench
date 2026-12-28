# Pi Workbench

Pi 的桌面工作台。按项目搜索和恢复本地会话，在多标签终端运行 Pi，浏览项目文件并查看子代理状态。

## 安装

从 [Releases](https://github.com/GrimoireKS/pi-workbench/releases) 下载对应 ZIP 并完整解压。macOS 版适用于 Apple Silicon，打开 `Pi Workbench.app`；Windows x64 版打开 `Pi Workbench.exe`，请保留同目录的其他文件。Windows 版未签名，macOS 版仅有本地临时签名，未经过 Apple 公证，系统可能阻止启动。

请先安装并配置 Pi CLI，确保在终端可以执行 `pi`。Windows 预览版支持 PATH 中的 `pi.exe` 或标准 npm 全局安装的 `@earendil-works/pi-coding-agent`。工作台读取本机 `~/.pi/agent/sessions/`，启动会话时会加载随附的桥接扩展。

## 开发

使用 Node.js 24 和 pnpm 11.7.0：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm dev
```

使用 `pnpm dist:mac` 或 `pnpm dist:win` 生成 ZIP，输出目录为 `dist/`。

## 输入、复制与排序

- 中文输入时，拼音显示在终端光标处。长拼音会在当前行内移动，终端内容保持原位。Windows 启动 Pi 时默认启用硬件光标，保留用户设置的 `PI_HARDWARE_CURSOR` 和 Pi 的显式光标偏好。
- 拖动选中文字，再按 `Ctrl+C`、`Ctrl+Shift+C` 或 `⌘C`，也可以点击「复制」或在选区上点右键。没有选区时，`Ctrl+C` 仍交给终端。若全屏程序接管了鼠标，Windows 和 Linux 可按住 Shift 拖选，macOS 可按住 Option 拖选。
- 左栏的「项目」和「会话」分别排序，默认均为最近更新优先。项目也可按项目名或匹配会话数排序，会话还可按创建时间、消息数量或标题排序。搜索后按匹配结果重新计算每个项目的会话数和最近更新时间。排序偏好保存在本机。

## 界面崩溃后会怎样

只要主进程仍在运行，界面崩溃时已启动的 Pi 和终端任务会继续执行。工作台会自动重新连接原终端，恢复标签顺序、选中项、面板布局、搜索条件、目录展开状态和文件预览。无需重新提交任务。断开期间退出的终端会显示最后的画面和退出码。

每个终端在主进程内存中保留当前画面和最多 2,000 行回滚记录。恢复时不向 Pi 重发用户输入。尚未送达终端的按键可能丢失。此功能不覆盖主进程崩溃、主动退出或系统重启。

60 秒内首次失败立即重载，第二次等待 2 秒，第三次禁用终端 WebGL 加速并重载。第四次暂停自动重试，后台任务继续运行。点击「以兼容模式重新连接」可再次尝试。关闭窗口并确认退出会结束任务。

## 关闭终端与诊断

运行中或尚未上报状态的终端关闭前会要求确认。关闭整个窗口时，只要仍有运行中的终端进程就会提示。确认后先尝试正常结束进程，超时后强制终止。若仍无法确认退出，保留标签页并允许重试。正在关闭的会话会在原进程结束后才能重新打开。

在设置中点「查看诊断日志」定位本机的 `workbench.log`。日志记录启动方式、运行时、进程 ID、临时终端 ID、退出码和耗时等信息，不收集会话内容、终端输出、命令参数或环境变量。单个文件达到 1 MiB 后轮转，保留一份旧日志。

使用 Node.js 24 执行 `pnpm test` 运行会话生命周期测试。Windows 测试还会用 node-pty 启动并关闭一个临时 Node.js 进程。

## 测试界面恢复

在可启动 Electron 的桌面环境中，使用与 Electron 匹配的原生模块运行 `pnpm test:recovery`。测试会构建工作台，使用临时配置和 6 个真实 PTY 运行测试程序，默认用 `forcefullyCrashRenderer()` 触发 20 次渲染进程崩溃。终端中出现 Chromium 的 `Crashing because hung` 属于预期现象。测试检查进程身份、离线输出、退出码、界面恢复、输入、窗口替换和最终清理。

可用 `CRASH_CYCLES` 调整轮数（最少 4）。在 macOS 或 Linux 上，将 `PI_TEST_CLI` 设为 Pi CLI 的 JavaScript 入口绝对路径，可切换为单独的离线 Pi 测试，验证崩溃前后会话、进程和未提交输入保持连续。该测试不发送模型请求。

在隔离测试环境中设置 `TEST_INPUT=1` 后运行 `pnpm test:recovery`，可额外验证真实索引排序和翻页、Chromium 输入法组合事件、鼠标拖选和复制。此选项会覆盖系统剪贴板。Windows 的原生输入法候选窗口仍需在本机检查。
