# 任务清单

## 任务 1：替换 FFmpeg WASM 核心文件并实现 FFmpegEngine 模块

- [x] 1.1 将 ffmpeg/ 目录下的核心文件替换为 @ffmpeg/core-mt@0.12.9 完整版（ffmpeg-core.js, ffmpeg-core.wasm, ffmpeg-core.worker.js），保留 ffmpeg.js 和 814.ffmpeg.js 封装层
- [x] 1.2 在 app.js 中实现 FFmpegEngine 对象：包含 init()、isReady()、writeFile()、readFile()、deleteFile()、exec()、onLog()、onProgress() 方法
- [x] 1.3 在 init() 中实现 SharedArrayBuffer 检测逻辑：可用时加载 core-mt 多线程版，不可用时降级到 core 单线程版
- [x] 1.4 在 init() 中添加加载状态提示和错误处理：加载中显示进度、失败时显示错误信息和重试按钮

## 任务 2：实现 FilterBuilder 滤镜构建器模块

- [x] 2.1 实现 escapeText(text) 函数：转义反斜杠、单引号、冒号、百分号为 FFmpeg drawtext 安全格式
- [x] 2.2 实现 buildRemoveFilter(videoWidth, videoHeight, rect, mode, options) 函数：百分比转像素坐标（含边界裁剪），根据 mode 生成 blur（split+crop+boxblur+overlay）、delogo、black（drawbox）三种滤镜表达式
- [x] 2.3 实现 buildAddFilter(config, videoWidth, videoHeight) 函数：根据 position 生成 drawtext 滤镜表达式，支持 topleft/topright/bottomleft/bottomright/center 五种位置
- [x] 2.4 实现 buildTileFilter(config, videoWidth, videoHeight) 函数：生成 3×3 网格共 9 个 drawtext 滤镜的逗号分隔链
- [x] 2.5 实现 validateWatermarkConfig(config) 函数：验证 text 非空、size 12-120、color 合法十六进制、opacity 0.05-1.0、position 为预定义值之一
- [x] 2.6 实现 validateRectPercent(rect) 函数：验证并裁剪 RectPercent 使 x/y 在 0-100、w/h 在 1-100、x+w≤100、y+h≤100

## 任务 3：实现视频处理主流程（替换 Canvas + MediaRecorder 方案）

- [x] 3.1 实现 probeVideo(file) 函数：使用 HTML5 Video 元素探测视频宽高信息
- [x] 3.2 实现 processVideo(file, buildFilterFn) 异步函数：初始化 FFmpeg → 写入文件 → 探测尺寸 → 构建滤镜 → 执行 FFmpeg 命令（-vf filter -c:v libx264 -preset ultrafast -crf 23 -c:a copy -movflags +faststart） → 读取输出 → 清理临时文件 → 返回 MP4 Blob
- [x] 3.3 重写 removeWatermark(file) 函数：调用 processVideo 并传入 FilterBuilder.buildRemoveFilter 作为滤镜构建函数
- [x] 3.4 重写 addWatermark(file) 函数：调用 processVideo 并传入 FilterBuilder.buildAddFilter 作为滤镜构建函数
- [x] 3.5 在 processVideo 中添加异常处理：try/finally 确保异常时也清理 FFmpeg FS 临时文件并恢复界面状态

## 任务 4：更新 UI 交互与事件绑定

- [x] 4.1 添加 videoInput change 事件处理：加载视频预览、探测视频信息、启用处理按钮、更新状态提示
- [x] 4.2 添加 processBtn click 事件处理：根据 currentTab 调用 removeWatermark 或 addWatermark，处理中禁用按钮、显示进度、完成后生成下载链接
- [x] 4.3 添加视频预览区域的拖拽框选事件（pointerdown/pointermove/pointerup）：实时绘制选区并同步更新坐标输入框
- [x] 4.4 添加坐标输入框 input 事件：同步更新预览画面上的选区矩形
- [x] 4.5 连接 FFmpegEngine 的 onProgress 回调到进度条更新

## 任务 5：处理 delogo 降级与字体加载

- [x] 5.1 在 FFmpegEngine 初始化后检测 delogo 滤镜可用性：尝试执行简单的 delogo 命令，不可用时在 UI 中标注并自动降级为 blur 模式
- [x] 5.2 实现字体文件加载逻辑：在 FFmpegEngine 初始化时将字体文件写入 FFmpeg 虚拟文件系统，buildAddFilter 中使用 fontfile 参数指定字体路径

## 任务 6：删除旧的 Canvas + MediaRecorder 代码

- [x] 6.1 从 app.js 中移除 processVideoWithCanvas 函数及其相关的 Canvas/MediaRecorder/Web Audio API 代码
- [x] 6.2 从 app.js 中移除 createBlurredRegion 和 drawWatermarkOnCanvas 函数
- [x] 6.3 确认所有视频处理流程已切换到 FFmpeg WASM 方案，无残留的旧方案引用

## 任务 7：属性测试（Property-Based Tests）

- [x] 7.1 [PBT] 属性 1：坐标转换边界安全性 — 对任意合法 RectPercent 和正整数视频尺寸，buildRemoveFilter 转换后的像素坐标不超出视频边界且最小值 ≥ 4
- [x] 7.2 [PBT] 属性 2：去水印滤镜模式正确性 — 对任意合法输入和任意模式，buildRemoveFilter 返回包含对应模式关键字的非空字符串
- [x] 7.3 [PBT] 属性 3：文字转义完整性 — 对任意非空字符串，escapeText 输出不包含未转义的特殊字符
- [x] 7.4 [PBT] 属性 4：加水印滤镜表达式完整性 — 对任意合法 WatermarkConfig（非平铺），buildAddFilter 返回包含 drawtext 和所有必要参数的字符串
- [x] 7.5 [PBT] 属性 5：平铺水印网格均匀性 — 对任意合法平铺配置，buildTileFilter 生成恰好 9 个 drawtext 滤镜
- [x] 7.6 [PBT] 属性 6：WatermarkConfig 验证正确性 — 对任意输入，验证函数在且仅在所有字段合法时返回 true
- [x] 7.7 [PBT] 属性 7：RectPercent 边界裁剪安全性 — 对任意数值输入，裁剪后的 RectPercent 满足所有约束条件
