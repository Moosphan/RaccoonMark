# RaccoonMark 🦝

一款基于浏览器的视频水印处理工具，支持去除水印和添加水印，所有处理在本地完成，无需上传至服务器。

## 功能特性

### 去除水印

- 三种去除模式：
  - **智能填充（推荐）**：基于 FFmpeg `delogo` 滤镜，智能填充水印区域
  - **智能修复（delogo）**：原生 `delogo` 滤镜直接处理
  - **纯色覆盖**：使用 `drawbox` 黑色填充覆盖水印区域
- 可视化框选：在视频预览画面上直接拖拽框选水印区域
- 支持手动输入精确坐标（百分比定位）
- 可调节模糊强度（5–50）

### 添加水印

- 自定义水印文字，支持中日韩等 Unicode 字符（内置 Noto Sans SC 字体）
- 可配置参数：
  - 字号（12–120）
  - 颜色（颜色选择器）
  - 透明度（0.05–1.0）
- 六种位置选项：左上、右上、左下、右下、居中、平铺（3×3 网格）

### 通用

- 保留原始音频轨道（`-c:a copy`）
- 音频流不兼容时自动降级为无音频输出
- 处理进度实时显示
- 处理完成后可直接下载结果文件（MP4）

## 技术架构

### 前端

- 纯原生 HTML / CSS / JavaScript，无框架依赖
- 深色主题 UI，响应式布局（移动端适配）
- 使用 CSS Grid 和 CSS 自定义属性构建界面
- Pointer Events API 实现视频画面上的拖拽框选

### 核心引擎

- **FFmpeg WASM**（`@ffmpeg/ffmpeg`）：在浏览器中运行 FFmpeg，所有视频处理完全在客户端完成
- 支持多线程模式（依赖 `SharedArrayBuffer`，需要服务端配置 COOP/COEP 响应头）
- 单线程降级：当 `SharedArrayBuffer` 不可用时，自动回退到 CDN 加载的单线程版本
- 视频编码：libx264，preset ultrafast，CRF 23
- 输出格式：MP4（`-movflags +faststart`）

### 滤镜构建

`FilterBuilder` 模块负责生成 FFmpeg 滤镜表达式：

- **去水印**：百分比坐标 → 像素坐标转换，自动边界裁剪（最小 4px），防止越界
- **加水印**：`drawtext` 滤镜，支持字体文件加载、文字转义（反斜杠、单引号、冒号、百分号）
- **平铺水印**：生成 9 个 `drawtext` 滤镜链，均匀分布在 3×3 网格上
- 输入验证：`validateWatermarkConfig` 和 `validateRectPercent` 确保参数合法

### 服务端

- Node.js 原生 `http` 模块实现的静态文件服务器
- 自动设置 `Cross-Origin-Opener-Policy` 和 `Cross-Origin-Embedder-Policy` 响应头，启用 `SharedArrayBuffer` 支持
- MIME 类型映射覆盖 HTML、CSS、JS、WASM、视频、字体等格式

### 测试

- 使用 **Vitest** 测试框架 + **fast-check** 属性测试库
- 滤镜构建逻辑提取为独立 ESM 模块（`filter-builder.mjs`），便于单元测试
- 属性测试覆盖：
  - 坐标转换边界安全性（像素坐标不越界，最小值 ≥ 4）
  - 去水印滤镜模式正确性
  - 文字转义完整性
  - 加水印滤镜表达式完整性
  - 平铺水印网格均匀性（恰好 9 个 drawtext）
  - 配置验证正确性
  - 矩形百分比裁剪安全性

## 快速开始

```bash
npm install
npm start
```

浏览器访问 `http://localhost:8080`。

运行测试：

```bash
npm test
```

## 项目结构

```
├── index.html              # 主页面
├── app.js                  # 前端应用逻辑（FFmpegEngine、FilterBuilder、UI 交互）
├── styles.css              # 样式（深色主题、响应式）
├── server.js               # Node.js 静态文件服务器（含 COOP/COEP 头）
├── filter-builder.mjs      # 滤镜构建纯逻辑模块（ESM，可测试）
├── filter-builder.test.mjs # 属性测试
├── vitest.config.js        # Vitest 配置
├── ffmpeg/                 # FFmpeg WASM 核心文件
│   ├── ffmpeg.js
│   ├── ffmpeg-core.js
│   ├── ffmpeg-core.wasm
│   └── ffmpeg-core.worker.js
└── fonts/
    └── NotoSansSC-Regular.ttf  # 中文字体
```

## 浏览器兼容性

- 推荐使用支持 `SharedArrayBuffer` 的现代浏览器（Chrome 92+、Firefox 79+、Edge 92+）以启用多线程处理
- 不支持 `SharedArrayBuffer` 的浏览器将自动降级为单线程模式

## License

[BSD 2-Clause](LICENSE)
