/**
 * 数值 → 展示比例（0..1）。
 *
 * linear：按 max 线性归一化；
 * log：使用 Math.log1p(max(0, x))，小值区间被拉伸、大值被压缩，
 *      适合展示 waterfall 中几十毫秒到几秒的耗时差异。
 *
 * v < 0 一律按 0 处理；max <= 0 返回 0；永不抛错。
 */
export function scaleValue(v: number, min: number, max: number, mode: 'linear' | 'log' = 'linear'): number {
  const safeV = Number.isFinite(v) ? v : 0;
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : 0;
  if (safeMax <= safeMin) return 0;
  const x = Math.max(0, safeV - safeMin);
  const span = safeMax - safeMin;
  if (mode === 'log') {
    const denom = Math.log1p(span);
    if (!Number.isFinite(denom) || denom <= 0) return 0;
    const ratio = Math.log1p(x) / denom;
    return Math.min(1, Math.max(0, ratio));
  }
  const ratio = x / span;
  return Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
}
