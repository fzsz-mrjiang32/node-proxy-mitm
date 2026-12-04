import { describe, expect, it } from 'vitest';
import { scaleValue } from '../../web/src/utils/scale';

describe('scaleValue', () => {
  it('linear 线性归一化', () => {
    expect(scaleValue(0, 0, 100, 'linear')).toBe(0);
    expect(scaleValue(50, 0, 100, 'linear')).toBe(0.5);
    expect(scaleValue(100, 0, 100, 'linear')).toBe(1);
  });

  it('log 放大小值、压缩大值', () => {
    const a = scaleValue(10, 0, 1000, 'log');
    const b = scaleValue(100, 0, 1000, 'log');
    const c = scaleValue(1000, 0, 1000, 'log');
    expect(a).toBeGreaterThan(0);
    expect(a / b).toBeGreaterThan(10 / 100);
    expect(c).toBe(1);
    expect(b).toBeGreaterThan(a);
  });

  it('负数与 v=0 安全', () => {
    expect(scaleValue(-5, 0, 100, 'log')).toBe(0);
    expect(scaleValue(0, 0, 100, 'log')).toBe(0);
    expect(scaleValue(Number.NaN, 0, 100, 'linear')).toBe(0);
  });

  it('max <= min 返回 0', () => {
    expect(scaleValue(5, 10, 10, 'linear')).toBe(0);
    expect(scaleValue(5, 20, 10, 'log')).toBe(0);
  });

  it('结果始终在 0..1', () => {
    expect(scaleValue(1e9, 0, 100)).toBe(1);
    expect(scaleValue(-1e9, 0, 100)).toBe(0);
  });
});
