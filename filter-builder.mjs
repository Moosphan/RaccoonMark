/**
 * FilterBuilder 模块 — 可在 Node.js 和浏览器中使用
 * 从 app.js 中提取的纯逻辑函数，用于测试
 */

function escapeText(text) {
  return text
    .replace(/\\/g, '\\\\\\\\')
    .replace(/'/g, "\\\\'")
    .replace(/:/g, '\\\\:')
    .replace(/%/g, '%%');
}

function buildRemoveFilter(videoWidth, videoHeight, rect, mode, options) {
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
      return `delogo=x=${x}:y=${y}:w=${w}:h=${h}:show=0`;
    }
    case 'delogo':
      return `delogo=x=${x}:y=${y}:w=${w}:h=${h}`;
    case 'black':
      return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
    default:
      return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
  }
}

function buildAddFilter(config, videoWidth, videoHeight, fontLoaded) {
  const { text, size, color, opacity, position } = config;
  const ffColor = color.replace('#', '0x');
  const escaped = escapeText(text);

  if (position === 'tile') {
    return buildTileFilter(config, videoWidth, videoHeight, fontLoaded);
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

  const fontPart = fontLoaded ? 'fontfile=/font.ttf:' : '';
  return `drawtext=${fontPart}text='${escaped}':fontsize=${size}:fontcolor=${ffColor}@${opacity}:x=${xExpr}:y=${yExpr}`;
}

function buildTileFilter(config, videoWidth, videoHeight, fontLoaded) {
  const { text, size, color, opacity } = config;
  const ffColor = color.replace('#', '0x');
  const escaped = escapeText(text);

  const fontPart = fontLoaded ? 'fontfile=/font.ttf:' : '';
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
}

function validateWatermarkConfig(config) {
  if (!config) return false;
  const { text, size, color, opacity, position } = config;
  if (typeof text !== 'string' || text.length === 0) return false;
  if (typeof size !== 'number' || size < 12 || size > 120) return false;
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) return false;
  if (typeof opacity !== 'number' || opacity < 0.05 || opacity > 1.0) return false;
  const validPositions = ['topleft', 'topright', 'bottomleft', 'bottomright', 'center', 'tile'];
  if (typeof position !== 'string' || !validPositions.includes(position)) return false;
  return true;
}

function validateRectPercent(rect) {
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
}

// ESM named exports
export {
  escapeText,
  buildRemoveFilter,
  buildAddFilter,
  buildTileFilter,
  validateWatermarkConfig,
  validateRectPercent,
};
