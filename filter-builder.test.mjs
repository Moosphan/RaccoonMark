import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  escapeText,
  buildRemoveFilter,
  buildAddFilter,
  buildTileFilter,
  validateWatermarkConfig,
  validateRectPercent,
} from './filter-builder.mjs';

// --- 生成器 ---

/** 合法的 RectPercent 生成器 */
const arbRectPercent = fc
  .tuple(
    fc.float({ min: 0, max: 99, noNaN: true }),
    fc.float({ min: 0, max: 99, noNaN: true }),
    fc.float({ min: 1, max: 100, noNaN: true }),
    fc.float({ min: 1, max: 100, noNaN: true })
  )
  .map(([x, y, w, h]) => {
    // 确保 x+w <= 100, y+h <= 100
    if (x + w > 100) w = 100 - x;
    if (y + h > 100) h = 100 - y;
    w = Math.max(1, w);
    h = Math.max(1, h);
    if (x + w > 100) x = 100 - w;
    if (y + h > 100) y = 100 - h;
    return { x, y, w, h };
  });

/** 正整数视频尺寸生成器（最小 8 以确保 ≥4 的约束可满足） */
const arbVideoSize = fc.tuple(
  fc.integer({ min: 8, max: 7680 }),
  fc.integer({ min: 8, max: 4320 })
);

/** 去水印模式生成器 */
const arbRemoveMode = fc.constantFrom('blur', 'delogo', 'black');

/** 模糊强度生成器 */
const arbBlurStrength = fc.integer({ min: 5, max: 50 });

const validPositions = ['topleft', 'topright', 'bottomleft', 'bottomright', 'center'];
const allPositions = [...validPositions, 'tile'];

/** 十六进制颜色生成器 */
const arbHexColor = fc
  .array(fc.integer({ min: 0, max: 255 }), { minLength: 3, maxLength: 3 })
  .map(([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''));

/** 合法的 WatermarkConfig 生成器（非平铺） */
const arbWatermarkConfig = fc.record({
  text: fc.string({ minLength: 1, maxLength: 50 }),
  size: fc.integer({ min: 12, max: 120 }),
  color: arbHexColor,
  opacity: fc.float({ min: Math.fround(0.05), max: Math.fround(1.0), noNaN: true }),
  position: fc.constantFrom(...validPositions),
});

/** 合法的 WatermarkConfig 生成器（平铺） */
const arbTileConfig = fc.record({
  text: fc.string({ minLength: 1, maxLength: 50 }),
  size: fc.integer({ min: 12, max: 120 }),
  color: arbHexColor,
  opacity: fc.float({ min: Math.fround(0.05), max: Math.fround(1.0), noNaN: true }),
  position: fc.constant('tile'),
});

// ============================================================
// 属性测试
// ============================================================

describe('属性 1：坐标转换边界安全性', () => {
  it('对任意合法 RectPercent 和正整数视频尺寸，像素坐标不超出视频边界且最小值 ≥ 4', () => {
    fc.assert(
      fc.property(arbVideoSize, arbRectPercent, arbRemoveMode, arbBlurStrength, ([vw, vh], rect, mode, strength) => {
        const filter = buildRemoveFilter(vw, vh, rect, mode, { blurStrength: strength });

        // 从滤镜字符串中提取像素坐标
        let x, y, w, h;
        const m = filter.match(/x=(\d+):y=(\d+):w=(\d+):h=(\d+)/);
        expect(m).not.toBeNull();
        x = parseInt(m[1]); y = parseInt(m[2]); w = parseInt(m[3]); h = parseInt(m[4]);

        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(w).toBeGreaterThanOrEqual(4);
        expect(h).toBeGreaterThanOrEqual(4);
        expect(x + w).toBeLessThanOrEqual(vw);
        expect(y + h).toBeLessThanOrEqual(vh);
      }),
      { numRuns: 500 }
    );
  });
});

describe('属性 2：去水印滤镜模式正确性', () => {
  it('对任意合法输入和任意模式，返回包含对应模式关键字的非空字符串', () => {
    fc.assert(
      fc.property(arbVideoSize, arbRectPercent, arbRemoveMode, arbBlurStrength, ([vw, vh], rect, mode, strength) => {
        const filter = buildRemoveFilter(vw, vh, rect, mode, { blurStrength: strength });
        expect(typeof filter).toBe('string');
        expect(filter.length).toBeGreaterThan(0);

        switch (mode) {
          case 'blur':
            expect(filter).toContain('delogo');
            break;
          case 'delogo':
            expect(filter).toContain('delogo');
            break;
          case 'black':
            expect(filter).toContain('drawbox');
            expect(filter).toContain('color=black');
            break;
        }
      }),
      { numRuns: 500 }
    );
  });
});

describe('属性 3：文字转义完整性', () => {
  it('对任意非空字符串，escapeText 输出不包含未转义的特殊字符', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 200 }), (text) => {
        const escaped = escapeText(text);
        expect(typeof escaped).toBe('string');

        // 检查没有未转义的冒号：冒号前面必须有 \\
        // 在转义后的字符串中，所有 : 应该以 \\: 形式出现
        // 所有 ' 应该以 \\' 形式出现
        // 所有 % 应该以 %% 形式出现

        // 移除所有已转义的序列后，不应再有特殊字符
        let cleaned = escaped;
        // 移除 \\\\\\\\ (转义后的反斜杠)
        cleaned = cleaned.replace(/\\\\\\\\/g, '');
        // 移除 \\' (转义后的单引号)
        cleaned = cleaned.replace(/\\\\'/g, '');
        // 移除 \\: (转义后的冒号)
        cleaned = cleaned.replace(/\\\\:/g, '');
        // 移除 %% (转义后的百分号)
        cleaned = cleaned.replace(/%%/g, '');

        // 清理后不应包含原始特殊字符
        expect(cleaned).not.toContain('\\');
        expect(cleaned).not.toContain("'");
        expect(cleaned).not.toContain(':');
        expect(cleaned).not.toContain('%');
      }),
      { numRuns: 500 }
    );
  });
});

describe('属性 4：加水印滤镜表达式完整性', () => {
  it('对任意合法 WatermarkConfig（非平铺），返回包含 drawtext 和所有必要参数的字符串', () => {
    fc.assert(
      fc.property(arbWatermarkConfig, arbVideoSize, (config, [vw, vh]) => {
        const filter = buildAddFilter(config, vw, vh, false);
        expect(typeof filter).toBe('string');
        expect(filter.length).toBeGreaterThan(0);
        expect(filter).toContain('drawtext');
        expect(filter).toContain('text=');
        expect(filter).toContain('fontsize=');
        expect(filter).toContain('fontcolor=');
        expect(filter).toContain('x=');
        expect(filter).toContain('y=');
      }),
      { numRuns: 500 }
    );
  });
});

describe('属性 5：平铺水印网格均匀性', () => {
  it('对任意合法平铺配置，生成恰好 9 个 drawtext 滤镜', () => {
    fc.assert(
      fc.property(arbTileConfig, arbVideoSize, (config, [vw, vh]) => {
        const filter = buildTileFilter(config, vw, vh, false);
        expect(typeof filter).toBe('string');
        expect(filter.length).toBeGreaterThan(0);

        // 计算 drawtext 出现次数
        const matches = filter.match(/drawtext=/g);
        expect(matches).not.toBeNull();
        expect(matches.length).toBe(9);
      }),
      { numRuns: 500 }
    );
  });
});

describe('属性 6：WatermarkConfig 验证正确性', () => {
  it('对任意合法配置返回 true', () => {
    const arbValidConfig = fc.record({
      text: fc.string({ minLength: 1, maxLength: 50 }),
      size: fc.integer({ min: 12, max: 120 }),
      color: arbHexColor,
      opacity: fc.float({ min: Math.fround(0.05), max: Math.fround(1.0), noNaN: true }),
      position: fc.constantFrom(...allPositions),
    });

    fc.assert(
      fc.property(arbValidConfig, (config) => {
        expect(validateWatermarkConfig(config)).toBe(true);
      }),
      { numRuns: 500 }
    );
  });

  it('对非法配置返回 false', () => {
    // 空 text
    expect(validateWatermarkConfig({ text: '', size: 36, color: '#ffffff', opacity: 0.5, position: 'center' })).toBe(false);
    // size 越界
    expect(validateWatermarkConfig({ text: 'a', size: 5, color: '#ffffff', opacity: 0.5, position: 'center' })).toBe(false);
    expect(validateWatermarkConfig({ text: 'a', size: 200, color: '#ffffff', opacity: 0.5, position: 'center' })).toBe(false);
    // color 非法
    expect(validateWatermarkConfig({ text: 'a', size: 36, color: 'red', opacity: 0.5, position: 'center' })).toBe(false);
    // opacity 越界
    expect(validateWatermarkConfig({ text: 'a', size: 36, color: '#ffffff', opacity: 0, position: 'center' })).toBe(false);
    expect(validateWatermarkConfig({ text: 'a', size: 36, color: '#ffffff', opacity: 2, position: 'center' })).toBe(false);
    // position 非法
    expect(validateWatermarkConfig({ text: 'a', size: 36, color: '#ffffff', opacity: 0.5, position: 'invalid' })).toBe(false);
    // null
    expect(validateWatermarkConfig(null)).toBe(false);
  });
});

describe('属性 7：RectPercent 边界裁剪安全性', () => {
  it('对任意数值输入，裁剪后满足所有约束条件', () => {
    fc.assert(
      fc.property(
        fc.float({ min: Math.fround(-200), max: Math.fround(300), noNaN: true }),
        fc.float({ min: Math.fround(-200), max: Math.fround(300), noNaN: true }),
        fc.float({ min: Math.fround(-200), max: Math.fround(300), noNaN: true }),
        fc.float({ min: Math.fround(-200), max: Math.fround(300), noNaN: true }),
        (x, y, w, h) => {
          const result = validateRectPercent({ x, y, w, h });

          expect(result.x).toBeGreaterThanOrEqual(0);
          expect(result.x).toBeLessThanOrEqual(100);
          expect(result.y).toBeGreaterThanOrEqual(0);
          expect(result.y).toBeLessThanOrEqual(100);
          expect(result.w).toBeGreaterThanOrEqual(1);
          expect(result.w).toBeLessThanOrEqual(100);
          expect(result.h).toBeGreaterThanOrEqual(1);
          expect(result.h).toBeLessThanOrEqual(100);
          expect(result.x + result.w).toBeLessThanOrEqual(100);
          expect(result.y + result.h).toBeLessThanOrEqual(100);
        }
      ),
      { numRuns: 500 }
    );
  });
});
