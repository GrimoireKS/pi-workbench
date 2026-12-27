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
