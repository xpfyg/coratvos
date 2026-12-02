export type MoveDirection = "left" | "right" | "up" | "down";

/** 按持久化顺序数组排列应用清单；新安装未记录的应用按原顺序追加到末尾 */
export function applyCustomAppOrder<T extends { id: string }>(items: T[], savedOrder?: string[]): T[] {
  if (!savedOrder || savedOrder.length === 0) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const result: T[] = [];
  const used = new Set<string>();

  for (const id of savedOrder) {
    const hit = byId.get(id);
    if (hit && !used.has(id)) {
      used.add(id);
      result.push(hit);
    }
  }
  for (const item of items) {
    if (!used.has(item.id)) {
      used.add(item.id);
      result.push(item);
    }
  }
  return result;
}

/** 方向键在同行或网格内移动某个应用的位置（超出边界返回 null） */
export function moveAppInOrder(
  orderedIds: string[],
  appId: string,
  dir: MoveDirection,
  cols = 5
): string[] | null {
  const idx = orderedIds.indexOf(appId);
  if (idx < 0) return null;

  const currentRow = Math.floor(idx / cols);
  const totalRows = Math.ceil(orderedIds.length / cols);

  let targetIdx = -1;
  if (dir === "left") targetIdx = idx - 1;
  else if (dir === "right") targetIdx = idx + 1;
  else if (dir === "up") targetIdx = idx - cols;
  else if (dir === "down") {
    if (currentRow + 1 >= totalRows) return null;
    targetIdx = Math.min(idx + cols, orderedIds.length - 1);
  }

  if (targetIdx < 0 || targetIdx >= orderedIds.length || targetIdx === idx) {
    return null;
  }

  const next = orderedIds.slice();
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}

/** 鼠标拖拽将 dragId 放置到 dropTargetId 的槽位 */
export function reorderAppToTarget(
  orderedIds: string[],
  dragId: string,
  dropTargetId: string
): string[] | null {
  if (dragId === dropTargetId) return null;
  const fromIdx = orderedIds.indexOf(dragId);
  const toIdx = orderedIds.indexOf(dropTargetId);
  if (fromIdx < 0 || toIdx < 0) return null;

  const next = orderedIds.slice();
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}
