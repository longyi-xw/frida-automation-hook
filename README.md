# Frida Hook GUI

基于 Electron + React 的跨平台桌面自动化 Hook 工具，面向移动端安全分析与逆向工程人员，通过图形化界面降低 Frida / ADB 等底层工具的使用门槛。已针对国内网络环境进行优化（pip 镜像、GitHub 代理提示）。

![Dashboard](srceenshots/img.png)

## 核心功能

### 环境管理
- 一键检测 Python、ADB、frida-tools、frida-server (设备端) 状态与版本
- 内置 pip 镜像源（清华 / 阿里 / 中科大 / 官方），安装 frida-tools 时自动启用
- GitHub Releases 连通性探测；网络受限时引导用户开启代理/梯子
- 干净的环境卸载：清理本地 pip 包、清除设备端 `/data/local/tmp/frida-server`

### 设备管理
- 基于 ADB 的设备发现，每 5s 自动刷新在线状态
- 同时支持 USB / Wi-Fi (`adb tcpip 5555` + `adb connect`) 连接
- Root 权限检测：依次尝试 `adb shell id` / `su -c id` / `su 0 id` / `su` 二进制定位，覆盖原生 Root、Magisk、SuperSU 与可调试镜像
- 多设备场景下所有 ADB 命令均带 `-s <serial>`，杜绝 "more than one device" 报错
- 设备 ABI 自动识别（arm / arm64 / x86 / x86_64）

### Hook 引擎
- 应用列表通过 `frida-ps -ai` 拉取，展示真实本地化标签（如 "抖音"、"京东"）而非派生名
- 一键 Spawn / Attach，已运行的应用直接显示状态徽章并提供 `退出` 按钮
- 自动部署 frida-server：根据设备 ABI 匹配版本，推送到 `/data/local/tmp/frida-server` 并静默启动
- 设备上线时自动启动已部署的 frida-server，无需手动 `adb shell` 启动
- 优雅停止：关闭 stdin -> SIGINT -> SIGTERM -> SIGKILL 四段式逐级升级，规避 frida CLI 的 Python 解释器关闭崩溃
- 最近脚本持久化（`userData/recent-scripts.json`，最多 8 个），侧栏一键复用

### 实时控制台
- 主进程产生的所有 stdout / stderr 通过 IPC 总线推送至前端
- 支持级别过滤（ALL / INFO / OK / WARN / ERROR / DEBUG）、关键字过滤、导出 `.log`、清空
- 拖动顶部边缘可调节高度，箭头按钮可折叠/展开

### 主题与偏好
- 跟随系统 / 浅色 / 深色三种主题模式（默认跟随系统）
- 5 种强调色预设：暖橙、海蓝、青绿、紫罗兰、玫瑰
- 紧凑 / 标准 / 宽松三档字体大小
- 偏好持久化于 `localStorage`

## 技术栈

| 层 | 技术 |
| - | - |
| 桌面壳 | Electron 31 |
| 构建 | electron-vite + Vite 5 + TypeScript 5 |
| 前端 | React 18 + 原生 CSS Variables + lucide-react 图标 |
| 主进程 | Node.js (child_process / https / fs) |
| 通信 | preload + contextBridge -> `window.hookApi` |
| 设备/Hook 依赖 | adb (platform-tools) + frida-tools / frida-server |

## 项目结构

```
src/
  shared/
    types.ts              # IPC 通道常量、领域类型（renderer / preload / main 共享）
  main/
    index.ts              # BrowserWindow 与服务装配
    ipc.ts                # ipcMain.handle 注册
    services/
      commandRunner.ts    # child_process.spawn 封装、日志管道、PATH 补丁
      logBus.ts           # 日志环形缓冲 + IPC 广播
      deviceService.ts    # ADB 设备/应用/Root/Wi-Fi/frida-server 探测
      environmentService.ts  # Python / ADB / frida-tools / frida-server 检测与安装
      hookEngine.ts       # frida CLI 进程管理 + 最近脚本 + 自动启动
  preload/
    index.ts              # contextBridge 暴露 window.hookApi
  renderer/
    index.html
    src/
      App.tsx             # 全部页面与对话框
      styles.css          # 全部样式（暗色/亮色 + 强调色 + 字体规模）
      main.tsx            # React mount
scripts/
  bump-version.mjs        # 打包时自动版本递增
srceenshots/               # 原型设计与当前实现截图
自动化hook工具.pdf          # 项目需求与架构说明文档
```

## 开发

```bash
pnpm install
pnpm dev          # electron-vite dev：renderer 热更 + 主进程 watch
pnpm typecheck    # tsc 严格模式校验 main / renderer
pnpm build        # 编译到 out/
```

> 项目不再内置 mock 模式，所有数据均来自真实 adb / frida-tools。请确保至少安装了 `adb`，并在使用 Hook 功能前完成 frida-tools 与 frida-server 的部署（环境页支持一键安装）。

## 生产打包

```bash
pnpm dist:mac     # macOS: dmg + zip（位于 release/）
pnpm dist:win     # Windows: zip（macOS 上交叉构建时仅生成 zip；NSIS 需 Wine）
pnpm dist:linux   # Linux: AppImage + deb
pnpm dist:all     # 三平台一次性出包
```

每条 `dist:*` 在 `electron-builder` 之前会自动执行 `pnpm bump-version`，再跑 `pnpm build`（含 typecheck）。

## 版本策略

`package.json#version` 起始为 **1.0.0**。每次执行任意 `dist:*` 脚本时，`scripts/bump-version.mjs` 会：

1. 找到最近一个 `v*` 形式的 git tag（没有则回退到 `HEAD~1`）。
2. 统计该基线到 `HEAD` 之间发生改动的文件数。
3. 改动 ≤ **5** 个文件：`PATCH` 自增（+0.0.1，对应需求中的 "0.01"）。
4. 改动 > **5** 个文件：`MINOR` 自增，`PATCH` 归零（+0.1.0，对应需求中的 "0.1"）。
5. 0 个文件：保留当前版本，不写回。

发版完成后，建议手动打 tag 以让下次统计的基线更新：

```bash
git tag v$(node -p "require('./package.json').version")
git push --tags
```

阈值与脚本可自行调整（`scripts/bump-version.mjs` 顶部的 `PATCH_THRESHOLD`）。

## 截图

| Dashboard | Environment | Devices | Hook |
| - | - | - | - |
| ![Dashboard](srceenshots/img.png) | ![Environment](srceenshots/img_1.png) | ![Devices](srceenshots/img_2.png) | ![Hook](srceenshots/img_4.png) |

## License

私有项目，未授权请勿外发。
