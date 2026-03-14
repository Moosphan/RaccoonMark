# 设计文档：FFmpeg 视频水印工具

## 概述

本项目是一个纯前端的视频水印工具，运行在浏览器中，提供去水印（模糊/纯色覆盖/delogo）和加水印（文字水印，支持位置、颜色、透明度、平铺）两大功能。当前实现基于 Canvas + MediaRecorder，存在输出格式受限（仅 WebM）、画质不可控、无法使用 FFmpeg 滤镜等问题。

本次重新设计的核心目标是：**迁移到功能完整的 FFmpeg WASM 构建版本**，利用 FFmpeg 的 `drawbox`、`boxblur`、`delogo`、`drawtext` 等滤镜实现水印操作，同时通过 `-c:a copy` 保留原始音频，输出 MP4 格式。

关键技术决策：放弃当前的 `@ffmpeg/core@0.12.9` UMD 精简版（编码能力不足，所有需要重新编码的操作都会 Aborted()），改用 `@ffmpeg/core-mt@0.12.9`（多线程完整版）或社区提供的完整编码能力构建版本。

## 架构

```mermaid
graph TD
    UI[用户界面 index.html] --> AppJS[应用逻辑 app.js]
    AppJS --> FFEngine[FFmpeg 引擎模块]
    FFEngine --> FFCore[FFmpeg WASM Core<br/>完整编码版本]
    
    subgraph 去水印流程
        R1[用户框选区域] --> R2[计算像素坐标]
        R2 --> R3[构建 FFmpeg 滤镜命令]
        R3 --> R4[FFmpeg 执行处理]
    end
    
    subgraph 加水印流程
        A1[用户配置水印参数] --> A2[生成 drawtext 滤镜]
        A2 --> A3[FFmpeg 执行处理]
    end
    
    FFEngine --> R3
    FFEngine --> A2
    
    Server[server.js<br/>COOP/COEP 头] -.-> UI
```

### 核心架构变更

当前架构（Canvas + MediaRecorder）→ 目标架构（FFmpeg WASM 滤镜）：

```mermaid
graph LR
    subgraph 当前方案
        V1[Video 元素播放] --> C1[Canvas 逐帧绘制]
        C1 --> MR[MediaRecorder 录制]
        MR --> WM[WebM 输出]
    end
    
    subgraph 目标方案
        F1[文件写入 FFmpeg FS] --> F2[FFmpeg 滤镜处理]
        F2 --> F3[libx264 编码]
        F3 --> MP4[MP4 输出]
    end
```

## 组件与接口

### 组件 1：FFmpeg 引擎（FFmpegEngine）

**职责**：封装 FFmpeg WASM 的加载、初始化和命令执行。

```javascript
// FFmpeg 引擎接口
const FFmpegEngine = {
  /** 加载并初始化 FFmpeg WASM，返回是否成功 */
  async init(): Promise<boolean>,
  
  /** 检查 FFmpeg 是否已加载就绪 */
  isReady(): boolean,
  
  /** 将文件写入 FFmpeg 虚拟文件系统 */
  async writeFile(name: string, data: Uint8Array): Promise<void>,
  
  /** 从 FFmpeg 虚拟文件系统读取文件 */
  async readFile(name: string): Promise<Uint8Array>,
  
  /** 删除 FFmpeg 虚拟文件系统中的文件 */
  async deleteFile(name: string): Promise<void>,
  
  /** 执行 FFmpeg 命令，返回退出码 */
  async exec(args: string[]): Promise<number>,
  
  /** 设置日志回调 */
  onLog(callback: (msg: string) => void): void,
  
  /** 设置进度回调 */
  onProgress(callback: (progress: { ratio: number }) => void): void,
}
```

**关键实现细节**：
- 使用 `@ffmpeg/ffmpeg@0.12.x` 的 `FFmpeg` 类
- 核心文件需替换为完整编码版本（含 libx264、libx265、aac 编码器）
- 加载时需要 `coreURL`、`wasmURL`（可能还需 `workerURL`）指向本地或 CDN 的完整版文件
- SharedArrayBuffer 依赖 COOP/COEP 头（server.js 已配置）

### 组件 2：水印处理器（WatermarkProcessor）

**职责**：根据用户参数构建 FFmpeg 滤镜命令并执行处理。

```javascript
const WatermarkProcessor = {
  /**
   * 去水印处理
   * @param file - 源视频文件
   * @param rect - 水印区域 {x, y, w, h} 百分比
   * @param mode - 去除方式: 'blur' | 'delogo' | 'black'
   * @param options - 额外参数 { blurStrength: number }
   * @returns 处理后的视频 Blob
   */
  async removeWatermark(file, rect, mode, options): Promise<Blob>,
  
  /**
   * 加水印处理
   * @param file - 源视频文件
   * @param config - 水印配置
   * @returns 处理后的视频 Blob
   */
  async addWatermark(file, config): Promise<Blob>,
}
```

### 组件 3：滤镜构建器（FilterBuilder）

**职责**：根据参数生成 FFmpeg 滤镜表达式字符串。

```javascript
const FilterBuilder = {
  /**
   * 构建去水印滤镜
   * @param videoWidth - 视频宽度（像素）
   * @param videoHeight - 视频高度（像素）
   * @param rect - 区域百分比 {x, y, w, h}
   * @param mode - 'blur' | 'delogo' | 'black'
   * @param options - { blurStrength: number }
   * @returns FFmpeg 滤镜字符串
   */
  buildRemoveFilter(videoWidth, videoHeight, rect, mode, options): string,
  
  /**
   * 构建加水印滤镜
   * @param config - { text, size, color, opacity, position }
   * @param videoWidth - 视频宽度
   * @param videoHeight - 视频高度
   * @returns FFmpeg 滤镜字符串
   */
  buildAddFilter(config, videoWidth, videoHeight): string,
}
```

## 数据模型

### 水印区域（RectPercent）

```javascript
/**
 * 水印区域，百分比坐标
 * @typedef {Object} RectPercent
 * @property {number} x - 左上角 X 坐标 (0-100)
 * @property {number} y - 左上角 Y 坐标 (0-100)
 * @property {number} w - 宽度 (1-100)
 * @property {number} h - 高度 (1-100)
 */
```

**验证规则**：
- x, y: 0 ≤ value ≤ 100
- w, h: 1 ≤ value ≤ 100
- x + w ≤ 100, y + h ≤ 100

### 水印配置（WatermarkConfig）

```javascript
/**
 * 加水印配置
 * @typedef {Object} WatermarkConfig
 * @property {string} text - 水印文字，非空
 * @property {number} size - 字号 (12-120)
 * @property {string} color - 颜色，十六进制格式 '#RRGGBB'
 * @property {number} opacity - 透明度 (0.05-1.0)
 * @property {string} position - 位置: 'topleft'|'topright'|'bottomleft'|'bottomright'|'center'|'tile'
 */
```

**验证规则**：
- text 不能为空字符串
- size 范围 12-120
- color 必须是合法的十六进制颜色值
- opacity 范围 0.05-1.0
- position 必须是预定义值之一


## 主要工作流程

### 去水印流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant App as app.js
    participant FB as FilterBuilder
    participant FE as FFmpegEngine
    participant FF as FFmpeg WASM

    U->>App: 上传视频 + 框选区域 + 选择模式
    App->>FE: init() 加载 FFmpeg
    FE->>FF: load(coreURL, wasmURL)
    FF-->>FE: 就绪
    App->>FE: writeFile('input.mp4', fileData)
    FE->>FF: FS 写入
    App->>FB: buildRemoveFilter(w, h, rect, mode, opts)
    FB-->>App: 滤镜字符串
    App->>FE: exec(['-i', 'input.mp4', '-vf', filter, '-c:a', 'copy', 'output.mp4'])
    FE->>FF: 执行命令
    FF-->>FE: 完成
    App->>FE: readFile('output.mp4')
    FE-->>App: Uint8Array
    App->>U: 生成下载链接
```

### 加水印流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant App as app.js
    participant FB as FilterBuilder
    participant FE as FFmpegEngine
    participant FF as FFmpeg WASM

    U->>App: 上传视频 + 配置水印参数
    App->>FE: init() 加载 FFmpeg
    App->>FE: writeFile('input.mp4', fileData)
    App->>FB: buildAddFilter(config, w, h)
    FB-->>App: drawtext 滤镜字符串
    App->>FE: exec(['-i', 'input.mp4', '-vf', filter, '-c:a', 'copy', 'output.mp4'])
    FE->>FF: 执行命令
    FF-->>FE: 完成
    App->>FE: readFile('output.mp4')
    FE-->>App: Uint8Array
    App->>U: 生成下载链接
```

## 关键函数与形式化规格

### 函数 1：buildRemoveFilter()

```javascript
function buildRemoveFilter(videoWidth, videoHeight, rect, mode, options) {
  // 将百分比转换为像素坐标
  const x = Math.round((rect.x / 100) * videoWidth);
  const y = Math.round((rect.y / 100) * videoHeight);
  const w = Math.round((rect.w / 100) * videoWidth);
  const h = Math.round((rect.h / 100) * videoHeight);
  
  switch (mode) {
    case 'blur':
      // 使用 split + boxblur + overlay 实现区域模糊
      return `split[main][blur];` +
             `[blur]crop=${w}:${h}:${x}:${y},` +
             `boxblur=${options.blurStrength || 25}[blurred];` +
             `[main][blurred]overlay=${x}:${y}`;
    case 'delogo':
      return `delogo=x=${x}:y=${y}:w=${w}:h=${h}`;
    case 'black':
      return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
  }
}
```

**前置条件**：
- `videoWidth > 0` 且 `videoHeight > 0`
- `rect` 满足 RectPercent 验证规则
- `mode` 是 `'blur'` | `'delogo'` | `'black'` 之一
- 当 `mode === 'blur'` 时，`options.blurStrength` 在 5-50 范围内

**后置条件**：
- 返回非空字符串，是合法的 FFmpeg 滤镜表达式
- 像素坐标不超出视频尺寸范围
- blur 模式返回 `split+crop+boxblur+overlay` 复合滤镜
- delogo 模式返回 `delogo` 滤镜
- black 模式返回 `drawbox` 滤镜

**循环不变量**：无循环

### 函数 2：buildAddFilter()

```javascript
function buildAddFilter(config, videoWidth, videoHeight) {
  const { text, size, color, opacity, position } = config;
  // FFmpeg drawtext 颜色格式：需要将 '#RRGGBB' 转为 FFmpeg 格式
  const ffColor = color.replace('#', '0x');
  const alpha = opacity;
  
  // 根据位置计算 x, y 表达式
  let xExpr, yExpr;
  switch (position) {
    case 'topleft':     xExpr = '20'; yExpr = '20'; break;
    case 'topright':    xExpr = 'w-tw-20'; yExpr = '20'; break;
    case 'bottomleft':  xExpr = '20'; yExpr = 'h-th-20'; break;
    case 'bottomright': xExpr = 'w-tw-20'; yExpr = 'h-th-20'; break;
    case 'center':      xExpr = '(w-tw)/2'; yExpr = '(h-th)/2'; break;
    case 'tile':        return buildTileFilter(config, videoWidth, videoHeight);
  }
  
  return `drawtext=text='${escapeText(text)}':` +
         `fontsize=${size}:fontcolor=${ffColor}@${alpha}:` +
         `x=${xExpr}:y=${yExpr}`;
}
```

**前置条件**：
- `config` 满足 WatermarkConfig 验证规则
- `videoWidth > 0` 且 `videoHeight > 0`

**后置条件**：
- 返回非空字符串，是合法的 FFmpeg drawtext 滤镜表达式
- 文字中的特殊字符已正确转义
- 平铺模式返回多个 drawtext 滤镜的链式组合

**循环不变量**：无循环（平铺模式中的循环见 buildTileFilter）

### 函数 3：buildTileFilter()

```javascript
function buildTileFilter(config, videoWidth, videoHeight) {
  const { text, size, color, opacity } = config;
  const ffColor = color.replace('#', '0x');
  const escaped = escapeText(text);
  
  // 生成 3x3 网格的 drawtext 滤镜链
  const filters = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const xExpr = `(w*${2*col+1}/6)-(tw/2)`;
      const yExpr = `(h*${2*row+1}/6)-(th/2)`;
      filters.push(
        `drawtext=text='${escaped}':fontsize=${size}:` +
        `fontcolor=${ffColor}@${opacity}:x=${xExpr}:y=${yExpr}`
      );
    }
  }
  return filters.join(',');
}
```

**前置条件**：
- 同 buildAddFilter 的前置条件

**后置条件**：
- 返回 9 个 drawtext 滤镜的逗号分隔链
- 每个滤镜的位置均匀分布在 3×3 网格中

**循环不变量**：
- 在第 `i` 次迭代后，`filters` 包含 `i` 个合法的 drawtext 滤镜表达式
- 每个滤镜的 (xExpr, yExpr) 对应网格中唯一的位置

### 函数 4：escapeText()

```javascript
function escapeText(text) {
  // FFmpeg drawtext 需要转义的特殊字符
  return text
    .replace(/\\/g, '\\\\\\\\')
    .replace(/'/g, "\\\\'")
    .replace(/:/g, '\\\\:')
    .replace(/%/g, '%%');
}
```

**前置条件**：
- `text` 是非空字符串

**后置条件**：
- 返回的字符串可安全用于 FFmpeg drawtext 的 `text` 参数
- 所有 `\`、`'`、`:`、`%` 字符已正确转义

### 函数 5：processVideo()（主处理函数）

```javascript
async function processVideo(file, buildFilterFn) {
  // 1. 确保 FFmpeg 已初始化
  if (!ffmpegEngine.isReady()) {
    await ffmpegEngine.init();
  }
  
  // 2. 写入源文件
  const inputData = new Uint8Array(await file.arrayBuffer());
  await ffmpegEngine.writeFile('input.mp4', inputData);
  
  // 3. 探测视频信息（宽高）
  const probeInfo = await probeVideo('input.mp4');
  
  // 4. 构建滤镜
  const filter = buildFilterFn(probeInfo.width, probeInfo.height);
  
  // 5. 执行 FFmpeg 命令
  const exitCode = await ffmpegEngine.exec([
    '-i', 'input.mp4',
    '-vf', filter,
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '23',
    '-c:a', 'copy',
    '-movflags', '+faststart',
    'output.mp4'
  ]);
  
  if (exitCode !== 0) throw new Error('FFmpeg 处理失败');
  
  // 6. 读取输出
  const outputData = await ffmpegEngine.readFile('output.mp4');
  
  // 7. 清理
  await ffmpegEngine.deleteFile('input.mp4');
  await ffmpegEngine.deleteFile('output.mp4');
  
  return new Blob([outputData], { type: 'video/mp4' });
}
```

**前置条件**：
- `file` 是合法的视频文件 File 对象
- `buildFilterFn` 是接受 (width, height) 返回滤镜字符串的函数
- 浏览器支持 SharedArrayBuffer（COOP/COEP 头已设置）

**后置条件**：
- 返回 MP4 格式的 Blob
- 原始音频流被完整保留（`-c:a copy`）
- FFmpeg 虚拟文件系统中的临时文件已清理

## 算法伪代码

### FFmpeg WASM 核心版本选择算法

```pascal
ALGORITHM selectFFmpegCore
INPUT: 当前项目环境
OUTPUT: 可用的 FFmpeg WASM 核心文件

BEGIN
  // 方案 1（推荐）：使用 @ffmpeg/core-mt 多线程完整版
  IF SharedArrayBuffer 可用 THEN
    coreURL ← '@ffmpeg/core-mt@0.12.9/dist/esm/ffmpeg-core.js'
    wasmURL ← '@ffmpeg/core-mt@0.12.9/dist/esm/ffmpeg-core.wasm'
    workerURL ← '@ffmpeg/core-mt@0.12.9/dist/esm/ffmpeg-core.worker.js'
    RETURN { coreURL, wasmURL, workerURL, multiThread: true }
  END IF
  
  // 方案 2（备选）：使用 @ffmpeg/core 单线程完整版
  // 注意：必须是完整版（非 UMD 精简版），需包含 libx264 编码器
  coreURL ← '@ffmpeg/core@0.12.9/dist/esm/ffmpeg-core.js'
  wasmURL ← '@ffmpeg/core@0.12.9/dist/esm/ffmpeg-core.wasm'
  RETURN { coreURL, wasmURL, workerURL: null, multiThread: false }
END
```

### 视频信息探测算法

```pascal
ALGORITHM probeVideo
INPUT: inputFileName (FFmpeg FS 中的文件名)
OUTPUT: { width, height, duration, hasAudio }

BEGIN
  // 方案 A：使用 ffprobe 功能（如果 WASM 版本支持）
  TRY
    result ← ffmpeg.exec(['-i', inputFileName, '-hide_banner'])
    // 从 stderr 日志中解析 "Video: ... WxH" 格式
    PARSE width, height, duration, hasAudio FROM result.logs
    RETURN { width, height, duration, hasAudio }
  CATCH
    // 方案 B：使用 HTML5 Video 元素探测
    videoEl ← CREATE <video> element
    videoEl.src ← URL.createObjectURL(file)
    WAIT FOR videoEl.loadedmetadata
    RETURN {
      width: videoEl.videoWidth,
      height: videoEl.videoHeight,
      duration: videoEl.duration,
      hasAudio: true  // 假设有音频，FFmpeg 会自动处理
    }
  END TRY
END
```

### 去水印滤镜构建算法

```pascal
ALGORITHM buildRemoveFilter
INPUT: videoWidth, videoHeight, rect{x,y,w,h}, mode, options
OUTPUT: FFmpeg 滤镜表达式字符串

BEGIN
  // 百分比转像素
  px ← round(rect.x / 100 * videoWidth)
  py ← round(rect.y / 100 * videoHeight)
  pw ← round(rect.w / 100 * videoWidth)
  ph ← round(rect.h / 100 * videoHeight)
  
  // 边界裁剪
  px ← clamp(px, 0, videoWidth - 4)
  py ← clamp(py, 0, videoHeight - 4)
  pw ← min(pw, videoWidth - px)
  ph ← min(ph, videoHeight - py)
  
  ASSERT px >= 0 AND py >= 0
  ASSERT pw >= 4 AND ph >= 4
  ASSERT px + pw <= videoWidth AND py + ph <= videoHeight
  
  SWITCH mode
    CASE 'blur':
      strength ← clamp(options.blurStrength, 5, 50)
      // split → crop 区域 → boxblur → overlay 回原位
      RETURN "split[main][blur];" +
             "[blur]crop={pw}:{ph}:{px}:{py}," +
             "boxblur={strength}[blurred];" +
             "[main][blurred]overlay={px}:{py}"
    
    CASE 'delogo':
      RETURN "delogo=x={px}:y={py}:w={pw}:h={ph}"
    
    CASE 'black':
      RETURN "drawbox=x={px}:y={py}:w={pw}:h={ph}:color=black:t=fill"
  END SWITCH
END
```

## 示例用法

```javascript
// 示例 1：去水印 - 模糊模式
const rect = { x: 70, y: 80, w: 24, h: 12 };
const filter = FilterBuilder.buildRemoveFilter(1920, 1080, rect, 'blur', { blurStrength: 25 });
// 输出: "split[main][blur];[blur]crop=461:130:1344:864,boxblur=25[blurred];[main][blurred]overlay=1344:864"

const blob = await processVideo(file, (w, h) => 
  FilterBuilder.buildRemoveFilter(w, h, rect, 'blur', { blurStrength: 25 })
);

// 示例 2：加水印 - 右下角
const config = { text: 'Sample', size: 36, color: '#ffffff', opacity: 0.3, position: 'bottomright' };
const filter2 = FilterBuilder.buildAddFilter(config, 1920, 1080);
// 输出: "drawtext=text='Sample':fontsize=36:fontcolor=0xffffff@0.3:x=w-tw-20:y=h-th-20"

// 示例 3：加水印 - 平铺
const tileConfig = { text: 'DRAFT', size: 48, color: '#ff0000', opacity: 0.15, position: 'tile' };
const filter3 = FilterBuilder.buildAddFilter(tileConfig, 1920, 1080);
// 输出: 9 个 drawtext 滤镜的链式组合

// 示例 4：FFmpeg 引擎初始化
await FFmpegEngine.init();
console.log(FFmpegEngine.isReady()); // true
```

## 正确性属性

*属性是在系统所有合法执行中都应成立的特征或行为——本质上是关于系统应做什么的形式化陈述。属性是人类可读规格与机器可验证正确性保证之间的桥梁。*

### 属性 1：坐标转换边界安全性

*对于任意*合法的 RectPercent（x, y 在 0-100，w, h 在 1-100，x+w ≤ 100，y+h ≤ 100）和任意正整数视频尺寸（videoWidth, videoHeight），buildRemoveFilter 转换后的像素坐标应满足 0 ≤ px, 0 ≤ py, px+pw ≤ videoWidth, py+ph ≤ videoHeight，且 pw ≥ 4, ph ≥ 4。

**验证需求: 需求 4.4, 8.2**

### 属性 2：去水印滤镜模式正确性

*对于任意*合法的 RectPercent、任意正整数视频尺寸和任意去水印模式（blur/delogo/black），buildRemoveFilter 应返回非空字符串，且：blur 模式包含 `split`、`boxblur`、`overlay` 关键字；delogo 模式包含 `delogo` 关键字；black 模式包含 `drawbox` 和 `color=black` 关键字。

**验证需求: 需求 4.1, 4.2, 4.3**

### 属性 3：文字转义完整性

*对于任意*非空字符串，escapeText 的输出中不应包含未转义的反斜杠、单引号、冒号或百分号字符。具体而言，输出中的 `\` 只能以 `\\\\` 形式出现，`'` 只能以 `\\'` 形式出现，`:` 只能以 `\\:` 形式出现，`%` 只能以 `%%` 形式出现。

**验证需求: 需求 5.3**

### 属性 4：加水印滤镜表达式完整性

*对于任意*合法的 WatermarkConfig（非平铺位置）和任意正整数视频尺寸，buildAddFilter 应返回包含 `drawtext`、`text=`、`fontsize=`、`fontcolor=` 和位置参数（`x=`、`y=`）的非空字符串。

**验证需求: 需求 5.1**

### 属性 5：平铺水印网格均匀性

*对于任意*合法的 WatermarkConfig（position 为 tile）和任意正整数视频尺寸，buildTileFilter 应生成恰好 9 个 drawtext 滤镜的逗号分隔链，且每个滤镜的位置对应 3×3 网格中的唯一位置。

**验证需求: 需求 5.2**

### 属性 6：WatermarkConfig 验证正确性

*对于任意* WatermarkConfig 输入，验证函数应在且仅在以下条件全部满足时返回合法：text 非空、size 在 12-120 范围内、color 为合法十六进制颜色（#RRGGBB）、opacity 在 0.05-1.0 范围内、position 为预定义值之一。

**验证需求: 需求 5.4**

### 属性 7：RectPercent 边界裁剪安全性

*对于任意*数值输入的 RectPercent（包括越界值），边界裁剪后的结果应满足：x 在 0-100 范围内，y 在 0-100 范围内，w 在 1-100 范围内，h 在 1-100 范围内，且 x+w ≤ 100，y+h ≤ 100。

**验证需求: 需求 3.4, 8.2**

## 错误处理

### 错误场景 1：FFmpeg WASM 加载失败

**条件**：网络问题、WASM 文件损坏、浏览器不支持 WebAssembly
**响应**：显示明确的错误信息，提示用户检查网络连接或更换浏览器
**恢复**：提供重试按钮，重新尝试加载

### 错误场景 2：SharedArrayBuffer 不可用

**条件**：COOP/COEP 头未正确设置，或浏览器不支持
**响应**：检测到后降级到单线程版本（@ffmpeg/core 而非 @ffmpeg/core-mt）
**恢复**：自动降级，用户无需操作

### 错误场景 3：FFmpeg 命令执行失败（exitCode !== 0）

**条件**：滤镜参数错误、输入文件格式不支持、编码器不可用
**响应**：捕获 FFmpeg 日志输出，显示具体错误原因
**恢复**：提示用户调整参数或更换视频文件

### 错误场景 4：内存不足

**条件**：视频文件过大，超出 WASM 内存限制（通常 2GB）
**响应**：捕获 OOM 错误，提示用户使用较小的视频文件
**恢复**：建议视频大小限制（如 500MB 以内）

### 错误场景 5：drawtext 字体不可用

**条件**：FFmpeg WASM 环境中没有可用的字体文件
**响应**：需要将字体文件（如 NotoSansSC）写入 FFmpeg 虚拟文件系统
**恢复**：在初始化时预加载字体文件，drawtext 使用 `fontfile` 参数指定

### 错误场景 6：delogo 滤镜不可用

**条件**：某些 FFmpeg WASM 构建版本可能未包含 delogo 滤镜
**响应**：检测到后自动降级为 blur 模式
**恢复**：在 UI 中标注 delogo 选项的可用性

## 测试策略

### 单元测试方法

- FilterBuilder 的所有函数应有独立的单元测试
- 测试 escapeText 对各种特殊字符的处理
- 测试百分比到像素的坐标转换边界情况
- 测试各种 position 值生成的 drawtext 表达式

### 基于属性的测试方法

**属性测试库**：fast-check

- 对任意合法的 RectPercent，buildRemoveFilter 返回的像素坐标不超出视频边界
- 对任意字符串，escapeText 的输出不包含未转义的特殊字符
- 对任意合法的 WatermarkConfig，buildAddFilter 返回非空字符串

### 集成测试方法

- 使用小型测试视频（几秒钟）验证完整的去水印和加水印流程
- 验证输出文件是合法的 MP4
- 验证输出文件包含音频流
- 验证 FFmpeg 引擎的初始化和清理流程

## 性能考虑

- **编码预设**：使用 `ultrafast` 预设以最大化 WASM 环境下的编码速度，牺牲少量压缩率
- **CRF 值**：默认 CRF 23，在质量和文件大小之间取得平衡
- **多线程**：优先使用 `@ffmpeg/core-mt` 利用 Web Worker 多线程加速
- **内存管理**：处理完成后立即清理 FFmpeg FS 中的文件，避免内存泄漏
- **进度反馈**：通过 FFmpeg 的 progress 回调实时更新进度条
- **文件大小限制**：建议前端限制上传文件大小（如 500MB），避免 WASM 内存溢出

## 安全考虑

- **COOP/COEP 头**：server.js 已正确设置，确保 SharedArrayBuffer 可用
- **文件验证**：在写入 FFmpeg FS 前验证文件类型（MIME type 检查）
- **命令注入防护**：所有用户输入（水印文字等）必须经过 escapeText 转义后才能用于 FFmpeg 命令参数
- **内存限制**：设置合理的文件大小上限，防止恶意大文件导致浏览器崩溃

## 依赖

| 依赖 | 版本 | 用途 |
|------|------|------|
| @ffmpeg/ffmpeg | 0.12.x | FFmpeg WASM 封装层（加载、执行命令） |
| @ffmpeg/core-mt | 0.12.9 | FFmpeg WASM 核心（多线程完整版，含 libx264） |
| @ffmpeg/core | 0.12.9 | FFmpeg WASM 核心（单线程备选） |
| 字体文件 | - | drawtext 滤镜所需的字体（如 NotoSansSC-Regular.ttf） |

### 关键变更说明

**移除的依赖**：
- 不再依赖 Canvas API 进行视频帧处理
- 不再依赖 MediaRecorder 进行视频录制
- 不再依赖 Web Audio API 进行音频提取

**新增的依赖**：
- @ffmpeg/core-mt（替换当前的 UMD 精简版 @ffmpeg/core）
- 字体文件（用于 drawtext 滤镜的中文/英文字体支持）

**保留的依赖**：
- server.js 的 COOP/COEP 头配置（SharedArrayBuffer 所需）
- 现有的 UI 结构（index.html, styles.css）基本保持不变
