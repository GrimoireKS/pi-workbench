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

## 关闭终端与诊断

运行中或尚未上报状态的终端关闭前会要求确认。关闭整个窗口时，只要仍有终端就会提示。确认后先尝试正常结束进程，超时后强制终止。若仍无法确认退出，保留标签页并允许重试。正在关闭的会话会在原进程结束后才能重新打开。

在设置中点「查看诊断日志」定位本机的 `workbench.log`。日志记录启动方式、运行时、进程 ID、临时终端 ID、退出码和耗时等信息，不收集会话内容、终端输出、命令参数或环境变量。单个文件达到 1 MiB 后轮转，保留一份旧日志。

使用 Node.js 24 执行 `pnpm test` 运行会话生命周期测试。Windows 测试还会用 node-pty 启动并关闭一个临时 Node.js 进程。
