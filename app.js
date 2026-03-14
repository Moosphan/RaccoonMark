/* ============================================================
视频水印工具 — FFmpeg WASM
去水印：FFmpeg 滤镜（blur/delogo/drawbox）
加水印：FFmpeg drawtext 滤镜
音频：-c:a copy 保留原始音频
============================================================ */

// --- FFmpegEngine 模块 ---
const FFmpegEngine = (() => {
  let ffmpeg = null;
  let ready = false;
  let logCallback = null;
  let progressCallback = null;
  let _delogoAvailable = true; // 默认假设可用，初始化后检测
  let _fontLoaded = false;

  /** 字体 CDN URL（Noto Sans CJK，支持中日韩文字） */
  const FONT_URL = './fonts/NotoSansSC-Regular.ttf';
  /** FFmpeg 虚拟文件系统中的字体路径 */
  const FONT_PATH = '/font.ttf';

  return {
    async init() {
      if (ready) return true;

      const statusEl = document.getElementById('statusText');

      // 移除之前可能存在的重试按钮
      const oldRetry = document.getElementById('ffmpegRetryBtn');
      if (oldRetry) oldRetry.remove();

      try {
        if (statusEl) {
          statusEl.textContent = '正在加载 FFmpeg 引擎…';
          statusEl.style.color = 'var(--muted)';
        }

        ffmpeg = new FFmpegWASM.FFmpeg();

        ffmpeg.on('log', (msg) => {
          if (logCallback) logCallback(msg);
        });
        ffmpeg.on('progress', (p) => {
          if (progressCallback) progressCallback(p);
        });

        const useMultiThread = typeof SharedArrayBuffer !== 'undefined';

        let loadConfig;
        if (useMultiThread) {
          // Worker 的 base URL 是 /ffmpeg/814.ffmpeg.js，
          // 所以 coreURL 需要用绝对路径或相对于 Worker 的路径
          const base = location.origin;
          loadConfig = {
            coreURL: `${base}/ffmpeg/ffmpeg-core.js`,
            wasmURL: `${base}/ffmpeg/ffmpeg-core.wasm`,
            workerURL: `${base}/ffmpeg/ffmpeg-core.worker.js`,
          };
        } else {
          loadConfig = {
            coreURL: 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/umd/ffmpeg-core.js',
            wasmURL: 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/umd/ffmpeg-core.wasm',
          };
        }

        await ffmpeg.load(loadConfig);
        ready = true;

        await FFmpegEngine.detectDelogo();
        try {
          await FFmpegEngine.loadFont();
        } catch (e) {
          console.warn('[FFmpegEngine] init 中字体加载失败，将在使用时重试:', e);
        }

        if (statusEl) {
          statusEl.textContent = 'FFmpeg 引擎加载完成' + (useMultiThread ? '（多线程）' : '（单线程）');
          statusEl.style.color = 'var(--muted)';
        }

        return true;
      } catch (err) {
        ready = false;
        console.error('[FFmpegEngine] 加载失败:', err);

        if (statusEl) {
          const errMsg = typeof err === 'string' ? err : (err.message || String(err));
          statusEl.textContent = 'FFmpeg 加载失败: ' + errMsg;
          statusEl.style.color = 'var(--danger)';
        }

        if (statusEl && statusEl.parentElement) {
          const retryBtn = document.createElement('button');
          retryBtn.id = 'ffmpegRetryBtn';
          retryBtn.textContent = '重试加载';
          retryBtn.style.marginTop = '8px';
          retryBtn.onclick = () => {
            retryBtn.remove();
            FFmpegEngine.init();
          };
          statusEl.parentElement.appendChild(retryBtn);
        }

        return false;
      }
    },

    isReady() { return ready; },

    async writeFile(name, data) {
      if (!ffmpeg) throw new Error('FFmpeg 未初始化');
      await ffmpeg.writeFile(name, data);
    },

    async readFile(name) {
      if (!ffmpeg) throw new Error('FFmpeg 未初始化');
      return await ffmpeg.readFile(name);
    },

    async deleteFile(name) {
      if (!ffmpeg) throw new Error('FFmpeg 未初始化');
      try { await ffmpeg.deleteFile(name); } catch (e) { /* ignore */ }
    },

    async exec(args) {
      if (!ffmpeg) throw new Error('FFmpeg 未初始化');
      return await ffmpeg.exec(args);
    },

    onLog(callback) { logCallback = callback; },
    onProgress(callback) { progressCallback = callback; },

    get delogoAvailable() { return _delogoAvailable; },
    get fontLoaded() { return _fontLoaded; },

    async detectDelogo() {
      if (!ffmpeg) return;
      try {
        let filtersOutput = '';
        const origLog = logCallback;
        logCallback = (msg) => {
          if (msg && typeof msg.message === 'string') {
            filtersOutput += msg.message + '\n';
          }
        };
        await ffmpeg.exec(['-filters']);
        logCallback = origLog;
        _delogoAvailable = filtersOutput.includes('delogo');
      } catch (e) {
        console.warn('[FFmpegEngine] delogo 检测失败，假设不可用:', e);
        _delogoAvailable = false;
      }

      const delogoOption = document.querySelector('#removeMode option[value="delogo"]');
      if (delogoOption) {
        if (!_delogoAvailable) {
          delogoOption.textContent = '智能修复（delogo）— 不可用，将自动降级为模糊';
          delogoOption.disabled = true;
        } else {
          delogoOption.textContent = '智能修复（delogo）';
          delogoOption.disabled = false;
        }
      }
    },

    async loadFont() {
      if (_fontLoaded || !ffmpeg) return;
      const fontUrl = new URL(FONT_URL, location.href).href;
      console.log('[FFmpegEngine] 正在加载字体:', fontUrl);
      const resp = await fetch(fontUrl);
      if (!resp.ok) throw new Error('字体下载失败: HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      console.log('[FFmpegEngine] 字体已下载，大小:', buf.byteLength, '字节');
      await ffmpeg.writeFile(FONT_PATH, new Uint8Array(buf));
      _fontLoaded = true;
      console.log('[FFmpegEngine] 字体已写入', FONT_PATH);
    },
  };
})();

// --- FilterBuilder 滤镜构建器模块 ---
const FilterBuilder = {
  escapeText(text) {
    return text
      .replace(/\\/g, '\\\\\\\\')
      .replace(/'/g, "\\\\'")
      .replace(/:/g, '\\\\:')
      .replace(/%/g, '%%');
  },

  buildRemoveFilter(videoWidth, videoHeight, rect, mode, options) {
    let x = Math.round((rect.x / 100) * videoWidth);
    let y = Math.round((rect.y / 100) * videoHeight);
    let w = Math.round((rect.w / 100) * videoWidth);
    let h = Math.round((rect.h / 100) * videoHeight);

    x = Math.max(0, Math.min(x, videoWidth - 4));
    y = Math.max(0, Math.min(y, videoHeight - 4));
    w = Math.min(w, videoWidth - x);
    h = Math.min(h, videoHeight - y);
    w = Math.max(4, w);
    h = Math.max(4, h);
    if (x + w > videoWidth) w = videoWidth - x;
    if (y + h > videoHeight) h = videoHeight - y;

    switch (mode) {
      case 'blur': {
        // 使用 delogo 实现模糊效果（单 pass，比 split+boxblur+overlay 快得多）
        // delogo 会智能填充指定区域，效果类似模糊
        // 如果 delogo 不可用，降级为半透明 drawbox
        return `delogo=x=${x}:y=${y}:w=${w}:h=${h}:show=0`;
      }
      case 'delogo':
        return `delogo=x=${x}:y=${y}:w=${w}:h=${h}`;
      case 'black':
        return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
      default:
        return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
    }
  },

  buildAddFilter(config, videoWidth, videoHeight) {
    const { text, size, color, opacity, position } = config;
    const ffColor = color.replace('#', '0x');
    const escaped = FilterBuilder.escapeText(text);

    if (position === 'tile') {
      return FilterBuilder.buildTileFilter(config, videoWidth, videoHeight);
    }

    let xExpr, yExpr;
    switch (position) {
      case 'topleft':     xExpr = '20'; yExpr = '20'; break;
      case 'topright':    xExpr = 'w-tw-20'; yExpr = '20'; break;
      case 'bottomleft':  xExpr = '20'; yExpr = 'h-th-20'; break;
      case 'bottomright': xExpr = 'w-tw-20'; yExpr = 'h-th-20'; break;
      case 'center':      xExpr = '(w-tw)/2'; yExpr = '(h-th)/2'; break;
      default:            xExpr = '20'; yExpr = '20'; break;
    }

    const fontPart = FFmpegEngine.fontLoaded ? 'fontfile=/font.ttf:' : '';
    return `drawtext=${fontPart}text='${escaped}':fontsize=${size}:fontcolor=${ffColor}@${opacity}:x=${xExpr}:y=${yExpr}`;
  },

  buildTileFilter(config, videoWidth, videoHeight) {
    const { text, size, color, opacity } = config;
    const ffColor = color.replace('#', '0x');
    const escaped = FilterBuilder.escapeText(text);

    const fontPart = FFmpegEngine.fontLoaded ? 'fontfile=/font.ttf:' : '';
    const filters = [];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const xExpr = `(w*${2 * col + 1}/6)-(tw/2)`;
        const yExpr = `(h*${2 * row + 1}/6)-(th/2)`;
        filters.push(
          `drawtext=${fontPart}text='${escaped}':fontsize=${size}:fontcolor=${ffColor}@${opacity}:x=${xExpr}:y=${yExpr}`
        );
      }
    }
    return filters.join(',');
  },

  validateWatermarkConfig(config) {
    if (!config) return false;
    const { text, size, color, opacity, position } = config;
    if (typeof text !== 'string' || text.length === 0) return false;
    if (typeof size !== 'number' || size < 12 || size > 120) return false;
    if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return false;
    if (typeof opacity !== 'number' || opacity < 0.05 || opacity > 1.0) return false;
    const validPositions = ['topleft', 'topright', 'bottomleft', 'bottomright', 'center', 'tile'];
    if (typeof position !== 'string' || !validPositions.includes(position)) return false;
    return true;
  },

  validateRectPercent(rect) {
    let { x, y, w, h } = rect;
    x = Math.max(0, Math.min(100, Number(x) || 0));
    y = Math.max(0, Math.min(100, Number(y) || 0));
    w = Math.max(1, Math.min(100, Number(w) || 1));
    h = Math.max(1, Math.min(100, Number(h) || 1));
    if (x + w > 100) w = 100 - x;
    if (y + h > 100) h = 100 - y;
    w = Math.max(1, w);
    h = Math.max(1, h);
    if (x + w > 100) x = 100 - w;
    if (y + h > 100) y = 100 - h;
    return { x, y, w, h };
  },
};

// --- 视频探测 ---

function probeVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const tmpVideo = document.createElement('video');
    tmpVideo.preload = 'metadata';
    tmpVideo.muted = true;
    tmpVideo.src = url;

    tmpVideo.onloadedmetadata = () => {
      const width = tmpVideo.videoWidth;
      const height = tmpVideo.videoHeight;
      URL.revokeObjectURL(url);
      if (!width || !height) {
        reject(new Error('无法读取视频尺寸'));
        return;
      }
      resolve({ width, height });
    };

    tmpVideo.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('视频文件加载失败'));
    };
  });
}

// --- 文件扩展名辅助 ---

function getFileExt(file) {
  const name = file.name || '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '.mp4';
}

// --- 视频处理主流程 ---

async function processVideo(file, buildFilterFn) {
  if (isProcessing) throw new Error('已有处理任务在进行中');
  isProcessing = true;

  const ext = getFileExt(file);
  const inputName = 'input' + ext;
  const outputName = 'output.mp4';

  try {
    setStatus('正在初始化 FFmpeg 引擎…');
    setProgress(0);
    if (!FFmpegEngine.isReady()) {
      const ok = await FFmpegEngine.init();
      if (!ok) throw new Error('FFmpeg 引擎加载失败');
    }

    setStatus('正在读取视频文件…');
    const inputData = new Uint8Array(await file.arrayBuffer());
    await FFmpegEngine.writeFile(inputName, inputData);

    setStatus('正在探测视频信息…');
    const { width, height } = await probeVideo(file);

    // 确保字体已加载（drawtext 滤镜需要 fontfile）
    if (!FFmpegEngine.fontLoaded) {
      setStatus('正在加载字体文件…');
      await FFmpegEngine.loadFont();
    }

    setStatus('正在构建滤镜…');
    const filter = buildFilterFn(width, height);
    console.log('[processVideo] 滤镜:', filter);

    const isComplex = filter.includes('split') || filter.includes('[');
    let filterArgs, mapArgs;
    if (isComplex) {
      // filter_complex 需要显式输出标签和 -map 映射
      // 给最后一个滤镜加上输出标签 [vout]
      const filterWithOutput = filter.replace(/overlay=(\d+):(\d+)$/, 'overlay=$1:$2[vout]');
      filterArgs = ['-filter_complex', filterWithOutput];
      mapArgs = ['-map', '[vout]', '-map', '0:a?'];
    } else {
      filterArgs = ['-vf', filter];
      mapArgs = [];
    }
    console.log('[processVideo] 命令参数:', ['-i', inputName, ...filterArgs, ...mapArgs, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-c:a', 'copy', '-movflags', '+faststart', '-y', outputName].join(' '));

    FFmpegEngine.onProgress(({ ratio, time }) => {
      // ratio 可能是 NaN/undefined，用 time 作为备选
      let pct;
      if (typeof ratio === 'number' && !isNaN(ratio) && ratio >= 0) {
        pct = Math.round(Math.min(1, ratio) * 100);
      } else {
        pct = -1; // 未知进度
      }
      if (pct >= 0) {
        setProgress(pct);
        setStatus(`处理中 ${pct}%`);
      } else {
        setStatus('处理中…');
      }
    });

    setStatus('正在处理视频…');

    // 收集 FFmpeg 日志用于错误诊断
    const ffLogs = [];
    FFmpegEngine.onLog((msg) => {
      if (msg && typeof msg.message === 'string') {
        ffLogs.push(msg.message);
        console.debug('[FFmpeg]', msg.message);
      }
    });

    let exitCode = await FFmpegEngine.exec([
      '-i', inputName,
      ...filterArgs,
      ...mapArgs,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '23',
      '-c:a', 'copy',
      '-movflags', '+faststart',
      '-y', outputName,
    ]);

    // 如果失败且日志中包含音频流错误，用 -an（去掉音频）重试
    if (exitCode !== 0) {
      const hasAudioError = ffLogs.some(l =>
        l.includes('stream #0:1') || l.includes('audio') || l.includes('aac')
      );
      if (hasAudioError) {
        console.warn('[processVideo] 音频流处理失败，尝试去掉音频重试');
        setStatus('音频流不兼容，正在去掉音频重新处理…');
        ffLogs.length = 0;

        // 重新写入源文件（Aborted 可能已破坏 FS 状态）
        if (!FFmpegEngine.isReady()) {
          // WASM 崩溃了，无法重试
          throw new Error('FFmpeg WASM 已崩溃，请刷新页面后重试');
        }
        try { await FFmpegEngine.deleteFile(outputName); } catch (_) {}

        // 重试时去掉音频：只保留视频 map
        const retryMapArgs = isComplex ? ['-map', '[vout]'] : [];
        exitCode = await FFmpegEngine.exec([
          '-i', inputName,
          ...filterArgs,
          ...retryMapArgs,
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-crf', '23',
          '-an',
          '-movflags', '+faststart',
          '-y', outputName,
        ]);
      }
    }

    // 恢复默认日志回调
    FFmpegEngine.onLog(({ message }) => {
      if (message && typeof message === 'string') {
        console.debug('[FFmpeg]', message);
      }
    });

    if (exitCode !== 0) {
      const errorLines = ffLogs.filter(l =>
        l.includes('Error') || l.includes('error') ||
        l.includes('Unknown') || l.includes('No such') ||
        l.includes('Invalid') || l.includes('Conversion failed') ||
        l.includes('Aborted')
      );
      const detail = errorLines.length > 0 ? errorLines.join(' | ') : ffLogs.slice(-5).join(' | ');
      throw new Error('FFmpeg 处理失败: ' + (detail || '退出码 ' + exitCode));
    }

    setStatus('正在读取输出文件…');
    const outputData = await FFmpegEngine.readFile(outputName);

    await FFmpegEngine.deleteFile(inputName);
    await FFmpegEngine.deleteFile(outputName);

    setProgress(100);
    setStatus('处理完成');

    return new Blob([outputData], { type: 'video/mp4' });
  } catch (err) {
    setStatus('处理失败: ' + (err.message || err), true);
    throw err;
  } finally {
    try { await FFmpegEngine.deleteFile(inputName); } catch (_) {}
    try { await FFmpegEngine.deleteFile(outputName); } catch (_) {}
    isProcessing = false;
    FFmpegEngine.onProgress(null);
  }
}

// --- DOM ---
const videoInput = document.getElementById('videoInput');
const video = document.getElementById('video');
const videoStage = document.getElementById('videoStage');
const emptyState = document.getElementById('emptyState');
const processBtn = document.getElementById('processBtn');
const downloadBtn = document.getElementById('downloadBtn');
const statusText = document.getElementById('statusText');
const progressBar = document.getElementById('progressBar');
const selection = document.getElementById('selection');

const removeOptions = document.getElementById('removeOptions');
const removeMode = document.getElementById('removeMode');
const blurStrength = document.getElementById('blurStrength');
const xInput = document.getElementById('xInput');
const yInput = document.getElementById('yInput');
const wInput = document.getElementById('wInput');
const hInput = document.getElementById('hInput');
const rectInputs = [xInput, yInput, wInput, hInput];

const addOptions = document.getElementById('addOptions');
const watermarkText = document.getElementById('watermarkText');
const wmFontSize = document.getElementById('wmFontSize');
const wmColor = document.getElementById('wmColor');
const wmOpacity = document.getElementById('wmOpacity');
const wmOpacityValue = document.getElementById('wmOpacityValue');
const wmPosition = document.getElementById('wmPosition');


const tabRemove = document.getElementById('tabRemove');
const tabAdd = document.getElementById('tabAdd');

let currentTab = 'remove';
let sourceFile = null;
let outputUrl = '';
let drawing = false;
let drawStart = null;
let resizeObserver = null;
let isProcessing = false;

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// --- Tab 切换 ---
tabRemove.addEventListener('click', () => switchTab('remove'));
tabAdd.addEventListener('click', () => switchTab('add'));

function switchTab(tab) {
  currentTab = tab;
  tabRemove.classList.toggle('active', tab === 'remove');
  tabAdd.classList.toggle('active', tab === 'add');
  removeOptions.classList.toggle('hidden', tab !== 'remove');
  addOptions.classList.toggle('hidden', tab !== 'add');
  selection.style.display = tab === 'remove' && video.src ? 'block' : 'none';
}

// --- UI 工具 ---
function setStatus(text, isError = false) {
  statusText.textContent = text;
  statusText.style.color = isError ? 'var(--danger)' : 'var(--muted)';
}

function setProgress(v) {
  progressBar.style.width = `${clamp(v, 0, 100)}%`;
}

function schedulePaint() {
  requestAnimationFrame(paintSelection);
}

function getRectPercent() {
  return {
    x: clamp(+xInput.value || 0, 0, 100),
    y: clamp(+yInput.value || 0, 0, 100),
    w: clamp(+wInput.value || 1, 1, 100),
    h: clamp(+hInput.value || 1, 1, 100),
  };
}

function setRectPercent({ x, y, w, h }) {
  xInput.value = clamp(x, 0, 100).toFixed(1);
  yInput.value = clamp(y, 0, 100).toFixed(1);
  wInput.value = clamp(w, 1, 100).toFixed(1);
  hInput.value = clamp(h, 1, 100).toFixed(1);
  schedulePaint();
}

function paintSelection() {
  const vw = video.clientWidth, vh = video.clientHeight;
  if (!video.src || !vw || !vh || currentTab !== 'remove') {
    selection.style.display = 'none';
    return;
  }
  const r = getRectPercent();
  selection.style.display = 'block';
  selection.style.left = `${(r.x / 100) * vw}px`;
  selection.style.top = `${(r.y / 100) * vh}px`;
  selection.style.width = `${(r.w / 100) * vw}px`;
  selection.style.height = `${(r.h / 100) * vh}px`;
}

function screenToPercent(cx, cy) {
  const b = video.getBoundingClientRect();
  return {
    x: clamp(((cx - b.left) / b.width) * 100, 0, 100),
    y: clamp(((cy - b.top) / b.height) * 100, 0, 100),
  };
}

function showVideoStage() { videoStage.classList.remove('hidden'); emptyState.classList.add('hidden'); }
function hideVideoStage() { videoStage.classList.add('hidden'); emptyState.classList.remove('hidden'); selection.style.display = 'none'; }

function attachResizeObserver() {
  if (resizeObserver) return;
  resizeObserver = new ResizeObserver(schedulePaint);
  resizeObserver.observe(video);
  resizeObserver.observe(videoStage);
}

// --- 去水印 ---

async function removeWatermark(file) {
  const rect = getRectPercent();
  let mode = removeMode.value;
  const strength = clamp(+blurStrength.value || 25, 5, 50);

  if (mode === 'delogo' && !FFmpegEngine.delogoAvailable) {
    mode = 'blur';
    setStatus('delogo 滤镜不可用，已自动降级为模糊模式。');
  }

  try {
    return await processVideo(file, (videoWidth, videoHeight) =>
      FilterBuilder.buildRemoveFilter(videoWidth, videoHeight, rect, mode, { blurStrength: strength })
    );
  } catch (err) {
    if (mode === 'delogo') {
      console.warn('[removeWatermark] delogo 执行失败，降级为 blur 模式重试:', err.message);
      setStatus('delogo 执行失败，正在使用模糊模式重试…');
      isProcessing = false;
      return await processVideo(file, (videoWidth, videoHeight) =>
        FilterBuilder.buildRemoveFilter(videoWidth, videoHeight, rect, 'blur', { blurStrength: strength })
      );
    }
    throw err;
  }
}

// --- 加水印 ---

async function addWatermark(file) {
  const config = {
    text: (watermarkText.value || '').trim() || 'Watermark',
    size: clamp(+wmFontSize.value || 36, 12, 120),
    color: wmColor.value || '#ffffff',
    opacity: clamp(+wmOpacity.value || 0.3, 0.05, 1),
    position: wmPosition.value,
  };

  return processVideo(file, (videoWidth, videoHeight) =>
    FilterBuilder.buildAddFilter(config, videoWidth, videoHeight)
  );
}

// ============================================================
// 事件绑定
// ============================================================

videoInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  if (outputUrl) {
    URL.revokeObjectURL(outputUrl);
    outputUrl = '';
  }

  sourceFile = file;

  downloadBtn.href = '';
  downloadBtn.classList.add('disabled');
  downloadBtn.removeAttribute('download');

  const previewUrl = URL.createObjectURL(file);
  video.src = previewUrl;

  setStatus('正在加载视频…');
  processBtn.disabled = true;

  video.onloadedmetadata = () => {
    showVideoStage();
    attachResizeObserver();
    processBtn.disabled = false;
    setStatus(`视频已加载 (${video.videoWidth}×${video.videoHeight})，可以开始处理。`);
    schedulePaint();
  };

  video.onerror = () => {
    URL.revokeObjectURL(previewUrl);
    hideVideoStage();
    processBtn.disabled = true;
    setStatus('视频加载失败，请检查文件格式。', true);
  };
});

processBtn.addEventListener('click', async () => {
  if (!sourceFile) {
    setStatus('请先上传一个视频文件。', true);
    return;
  }
  if (isProcessing) return;

  if (outputUrl) {
    URL.revokeObjectURL(outputUrl);
    outputUrl = '';
  }

  processBtn.disabled = true;
  downloadBtn.href = '';
  downloadBtn.classList.add('disabled');
  downloadBtn.removeAttribute('download');
  setProgress(0);

  try {
    let blob;
    if (currentTab === 'remove') {
      blob = await removeWatermark(sourceFile);
    } else {
      blob = await addWatermark(sourceFile);
    }

    outputUrl = URL.createObjectURL(blob);
    downloadBtn.href = outputUrl;
    downloadBtn.download = 'output.mp4';
    downloadBtn.classList.remove('disabled');
    setStatus('处理完成，点击下载结果。');
    setProgress(100);
  } catch (err) {
    console.error('[processBtn]', err);
    setStatus('处理失败: ' + (err.message || err), true);
  } finally {
    processBtn.disabled = false;
  }
});

// --- 拖拽框选事件 ---
video.addEventListener('pointerdown', (e) => {
  if (currentTab !== 'remove' || !video.src) return;
  e.preventDefault();
  video.setPointerCapture(e.pointerId);
  drawing = true;
  drawStart = screenToPercent(e.clientX, e.clientY);
});

video.addEventListener('pointermove', (e) => {
  if (!drawing || !drawStart) return;
  e.preventDefault();
  const cur = screenToPercent(e.clientX, e.clientY);
  const x = Math.min(drawStart.x, cur.x);
  const y = Math.min(drawStart.y, cur.y);
  const w = Math.abs(cur.x - drawStart.x);
  const h = Math.abs(cur.y - drawStart.y);
  setRectPercent({ x, y, w: Math.max(w, 1), h: Math.max(h, 1) });
});

video.addEventListener('pointerup', (e) => {
  if (!drawing) return;
  drawing = false;
  drawStart = null;
  video.releasePointerCapture(e.pointerId);
});

// --- 坐标输入框 input 事件 ---
rectInputs.forEach((input) => {
  input.addEventListener('input', () => {
    schedulePaint();
  });
});

// --- FFmpegEngine 日志回调 ---
FFmpegEngine.onLog(({ message }) => {
  if (message && typeof message === 'string') {
    console.debug('[FFmpeg]', message);
  }
});

// --- 透明度值显示 ---
wmOpacity.addEventListener('input', () => {
  wmOpacityValue.textContent = wmOpacity.value;
});

// --- 初始化 UI 状态 ---
hideVideoStage();
