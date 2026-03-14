# 需求文档

## 简介

本文档定义了 FFmpeg 视频水印工具的功能需求。该工具是一个纯前端应用，运行在浏览器中，使用 FFmpeg WASM 完整版实现视频去水印（模糊/delogo/纯色覆盖）和加水印（文字水印）功能，输出 MP4 格式并保留原始音频。

## 术语表

- **FFmpegEngine**：FFmpeg WASM 引擎模块，负责加载、初始化和执行 FFmpeg 命令
- **FilterBuilder**：滤镜构建器模块，根据用户参数生成 FFmpeg 滤镜表达式字符串
- **WatermarkProcessor**：水印处理器模块，协调滤镜构建和 FFmpeg 执行完成视频处理
- **RectPercent**：水印区域数据结构，使用百分比坐标表示（x, y, w, h 均为 0-100）
- **WatermarkConfig**：加水印配置数据结构，包含文字、字号、颜色、透明度、位置等参数
- **COOP/COEP**：Cross-Origin-Opener-Policy 和 Cross-Origin-Embedder-Policy HTTP 头，SharedArrayBuffer 的前置条件
- **drawtext**：FFmpeg 的文字绘制滤镜
- **delogo**：FFmpeg 的水印智能修复滤镜
- **boxblur**：FFmpeg 的区域模糊滤镜

## 需求

### 需求 1：FFmpeg 引擎初始化

**用户故事：** 作为用户，我希望工具能自动加载 FFmpeg WASM 引擎，以便我可以使用 FFmpeg 滤镜处理视频。

#### 验收标准

1. WHEN 用户首次触发视频处理操作, THE FFmpegEngine SHALL 加载并初始化 FFmpeg WASM 完整版核心文件（包含 libx264 编码器）
2. WHILE FFmpegEngine 正在加载, THE 系统 SHALL 在界面上显示加载进度提示
3. WHEN FFmpegEngine 加载完成, THE FFmpegEngine SHALL 报告就绪状态且后续处理操作可立即执行
4. IF FFmpeg WASM 加载失败, THEN THE 系统 SHALL 显示明确的错误信息并提供重试按钮
5. IF SharedArrayBuffer 不可用, THEN THE FFmpegEngine SHALL 自动降级到单线程版本（@ffmpeg/core）

### 需求 2：视频文件上传与预览

**用户故事：** 作为用户，我希望上传视频文件后能预览内容，以便我可以确认视频并框选水印区域。

#### 验收标准

1. WHEN 用户通过文件选择器选择视频文件, THE 系统 SHALL 在预览区域加载并显示该视频
2. WHEN 视频加载完成, THE 系统 SHALL 启用处理按钮并更新状态提示
3. WHEN 视频加载完成, THE 系统 SHALL 探测视频的宽度、高度信息用于后续滤镜计算

### 需求 3：去水印区域框选

**用户故事：** 作为用户，我希望在视频预览画面上拖拽框选水印区域，以便精确指定需要去除的区域。

#### 验收标准

1. WHILE 处于去水印模式, THE 系统 SHALL 允许用户在视频预览画面上拖拽绘制矩形选区
2. WHEN 用户拖拽绘制选区, THE 系统 SHALL 实时显示选区矩形并同步更新坐标输入框的值
3. WHEN 用户修改坐标输入框的值, THE 系统 SHALL 同步更新预览画面上的选区矩形
4. THE 系统 SHALL 将选区坐标以百分比形式（RectPercent）存储，x 和 y 范围为 0-100，w 和 h 范围为 1-100

### 需求 4：去水印处理

**用户故事：** 作为用户，我希望选择不同的去水印方式处理视频，以便去除视频中的水印。

#### 验收标准

1. WHEN 用户选择模糊模式并执行去水印, THE FilterBuilder SHALL 生成 split+crop+boxblur+overlay 复合滤镜表达式
2. WHEN 用户选择 delogo 模式并执行去水印, THE FilterBuilder SHALL 生成 delogo 滤镜表达式
3. WHEN 用户选择纯色覆盖模式并执行去水印, THE FilterBuilder SHALL 生成 drawbox 滤镜表达式
4. WHEN FilterBuilder 将 RectPercent 转换为像素坐标, THE FilterBuilder SHALL 确保像素坐标不超出视频尺寸范围（0 ≤ x, x+w ≤ videoWidth, 0 ≤ y, y+h ≤ videoHeight）
5. IF delogo 滤镜在当前 FFmpeg 构建版本中不可用, THEN THE 系统 SHALL 自动降级为模糊模式并在界面上标注可用性

### 需求 5：加水印处理

**用户故事：** 作为用户，我希望为视频添加文字水印并自定义样式和位置，以便保护视频版权。

#### 验收标准

1. WHEN 用户配置水印参数并执行加水印, THE FilterBuilder SHALL 生成包含文字、字号、颜色、透明度和位置的 drawtext 滤镜表达式
2. WHEN 用户选择平铺位置, THE FilterBuilder SHALL 生成 9 个 drawtext 滤镜的链式组合，均匀分布为 3×3 网格
3. WHEN 水印文字包含特殊字符（反斜杠、单引号、冒号、百分号）, THE FilterBuilder SHALL 对特殊字符进行正确转义以确保 FFmpeg 命令安全执行
4. THE 系统 SHALL 验证 WatermarkConfig 参数：text 非空、size 范围 12-120、color 为合法十六进制颜色、opacity 范围 0.05-1.0、position 为预定义值之一

### 需求 6：视频编码与输出

**用户故事：** 作为用户，我希望处理后的视频以 MP4 格式输出并保留原始音频，以便获得高质量的处理结果。

#### 验收标准

1. WHEN 视频处理执行时, THE WatermarkProcessor SHALL 使用 libx264 编码器、ultrafast 预设和 CRF 23 参数进行视频编码
2. WHEN 输入视频包含音频流, THE WatermarkProcessor SHALL 使用 `-c:a copy` 参数完整保留原始音频流
3. WHEN 视频处理完成, THE WatermarkProcessor SHALL 输出 MP4 格式（MIME 类型为 video/mp4）的视频文件
4. WHEN 视频处理完成, THE 系统 SHALL 清理 FFmpeg 虚拟文件系统中的所有临时文件（input.mp4 和 output.mp4）
5. IF FFmpeg 命令执行失败（退出码非零）, THEN THE 系统 SHALL 捕获 FFmpeg 日志输出并显示具体错误原因

### 需求 7：处理进度与下载

**用户故事：** 作为用户，我希望看到视频处理进度并在完成后下载结果，以便了解处理状态并获取输出文件。

#### 验收标准

1. WHILE 视频正在处理, THE 系统 SHALL 通过进度条实时显示 FFmpeg 的处理进度
2. WHEN 视频处理完成, THE 系统 SHALL 生成下载链接并启用下载按钮
3. WHILE 视频正在处理, THE 系统 SHALL 禁用处理按钮以防止重复提交

### 需求 8：输入验证与错误处理

**用户故事：** 作为用户，我希望工具能验证我的输入并在出错时给出清晰提示，以便我能正确使用工具。

#### 验收标准

1. WHEN 用户未上传视频文件就点击处理按钮, THE 系统 SHALL 提示用户先上传视频文件
2. WHEN RectPercent 参数不满足验证规则（x+w>100 或 y+h>100）, THE FilterBuilder SHALL 对坐标进行边界裁剪使其合法
3. IF 视频文件过大超出 WASM 内存限制, THEN THE 系统 SHALL 提示用户使用较小的视频文件（建议 500MB 以内）
4. IF 处理过程中发生异常, THEN THE 系统 SHALL 清理 FFmpeg 虚拟文件系统中的临时文件并恢复界面到可操作状态

### 需求 9：服务器 COOP/COEP 配置

**用户故事：** 作为开发者，我希望服务器正确设置安全头，以便 SharedArrayBuffer 可用于 FFmpeg 多线程处理。

#### 验收标准

1. THE server.js SHALL 在所有 HTTP 响应中设置 `Cross-Origin-Opener-Policy: same-origin` 头
2. THE server.js SHALL 在所有 HTTP 响应中设置 `Cross-Origin-Embedder-Policy: require-corp` 头
3. THE server.js SHALL 正确设置 `.wasm` 文件的 MIME 类型为 `application/wasm`
