import { onBeforeUnmount, ref, type Ref } from 'vue';

/**
 * 移动端「长按 300ms 拖拽排序」组合式函数（F10.2）。
 *
 * 与桌面端 HTML5 drag（draggable + dragstart/dragover/drop）并存：
 * - 触屏：touchstart 起计时，按住 300ms 后「武装」为拖拽态（轻微震动反馈），
 *   touchmove 用 elementFromPoint 找目标卡片（卡片需带 data-drag-index），
 *   touchend 落点结算并回调 onReorder。
 * - 武装后 touchmove preventDefault，避免拖动时页面跟着滚动。
 *
 * 用法（规则列表 v0.9.0 起移除移动端 ↑↓ 排序按钮，统一长按拖拽）：
 *   const lp = useLongPressDragSort({ enabled: () => touchUI.value, count: () => rules.value.length, onReorder });
 *   <article :data-drag-index="i" @touchstart="lp.onTouchStart($event, i)" ...>
 */
export interface LongPressDragOptions {
  /** 是否启用（一般传 () => touchUI.value；禁用时 touch 事件全部忽略，走桌面拖拽） */
  enabled: () => boolean;
  /** 列表长度（越界保护） */
  count: () => number;
  /** 落点结算回调：from 拖到 to，调用方负责重排并持久化 */
  onReorder: (from: number, to: number) => void | Promise<void>;
  /** 长按判定时长，默认 300ms（F10.2 验收口径） */
  pressMs?: number;
}

export interface LongPressDragState {
  /** 已武装（长按命中），卡片高亮进入拖拽态 */
  armed: Ref<boolean>;
  /** 当前拖起的卡片下标 */
  dragIndex: Ref<number | null>;
  /** 悬停目标下标 */
  overIndex: Ref<number | null>;
  onTouchStart: (e: TouchEvent, i: number) => void;
  onTouchMove: (e: TouchEvent) => void;
  onTouchEnd: (e: TouchEvent) => void;
  /** 组件卸载 / 手动取消时清理 */
  reset: () => void;
}

export function useLongPressDragSort(options: LongPressDragOptions): LongPressDragState {
  const pressMs = options.pressMs ?? 300;
  const armed = ref(false);
  const dragIndex = ref<number | null>(null);
  const overIndex = ref<number | null>(null);

  let timer: number | undefined;
  let startIndex = -1;

  function clearTimer(): void {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  }

  /** 落点处的卡片下标（elementFromPoint + data-drag-index） */
  function indexAt(x: number, y: number): number | null {
    const el = document.elementFromPoint(x, y);
    const card = el?.closest('[data-drag-index]');
    if (!card) return null;
    const raw = (card as HTMLElement).dataset.dragIndex;
    if (raw == null) return null;
    const i = Number(raw);
    return Number.isInteger(i) && i >= 0 && i < options.count() ? i : null;
  }

  function onTouchStart(e: TouchEvent, i: number): void {
    if (!options.enabled()) return;
    const touch = e.touches[0];
    if (!touch) return;
    startIndex = i;
    clearTimer();
    timer = window.setTimeout(() => {
      timer = undefined;
      armed.value = true;
      dragIndex.value = i;
      overIndex.value = i;
      // 轻微震动反馈：长按命中（不支持震动的环境静默忽略）
      try {
        navigator.vibrate?.(12);
      } catch {
        /* ignore */
      }
    }, pressMs);
  }

  function onTouchMove(e: TouchEvent): void {
    if (!armed.value) return;
    // 已进入拖拽态：阻止页面滚动，让手势专注在列表排序上
    e.preventDefault();
    const touch = e.touches[0];
    if (!touch) return;
    const target = indexAt(touch.clientX, touch.clientY);
    if (target !== null) overIndex.value = target;
  }

  function onTouchEnd(e: TouchEvent): void {
    clearTimer();
    if (!armed.value) {
      startIndex = -1;
      return;
    }
    const touch = e.changedTouches[0];
    const from = dragIndex.value;
    const target = touch ? indexAt(touch.clientX, touch.clientY) : null;
    armed.value = false;
    dragIndex.value = null;
    overIndex.value = null;
    startIndex = -1;
    if (from === null || target === null || from === target) return;
    void options.onReorder(from, target);
  }

  function reset(): void {
    clearTimer();
    armed.value = false;
    dragIndex.value = null;
    overIndex.value = null;
    startIndex = -1;
  }

  onBeforeUnmount(reset);

  return { armed, dragIndex, overIndex, onTouchStart, onTouchMove, onTouchEnd, reset };
}
