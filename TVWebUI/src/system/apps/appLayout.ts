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

export interface HomeFolderItem {
  id: string;
  name: string;
  appIds: string[];
}

export type HomeGridItem<T extends { id: string } = { id: string }> =
  | { kind: "app"; id: string; app: T }
  | { kind: "folder"; id: string; folder: HomeFolderItem; apps: T[] };

/** 将应用列表、文件夹与自定义顺序合成桌面网格项目（文件夹内应用不重复出现在顶层） */
export function buildHomeGridItems<T extends { id: string }>(
  apps: T[],
  folders: HomeFolderItem[] = [],
  savedOrder: string[] = []
): HomeGridItem<T>[] {
  const byId = new Map(apps.map((a) => [a.id, a]));
  const folderedAppIds = new Set<string>();
  const folderItems: HomeGridItem<T>[] = [];

  for (const f of folders) {
    const resolved: T[] = [];
    for (const appId of f.appIds) {
      if (folderedAppIds.has(appId)) continue;
      const app = byId.get(appId);
      if (app) {
        folderedAppIds.add(appId);
        resolved.push(app);
      }
    }
    if (resolved.length > 0) {
      folderItems.push({ kind: "folder", id: f.id, folder: { ...f, appIds: resolved.map((a) => a.id) }, apps: resolved });
    }
  }

  const topApps: HomeGridItem<T>[] = apps
    .filter((a) => !folderedAppIds.has(a.id))
    .map((app) => ({ kind: "app", id: app.id, app }));

  return applyCustomAppOrder([...topApps, ...folderItems], savedOrder);
}

/** 基于当前应用在顶层槽位中创建新文件夹 */
export function createFolderWithApp(
  folders: HomeFolderItem[],
  homeAppOrder: string[],
  appId: string,
  name: string,
  folderId?: string
): { nextFolders: HomeFolderItem[]; nextOrder: string[]; folder: HomeFolderItem } {
  const cleanId =
    (folderId && folderId.trim()) ||
    `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const cleanName = name.trim().slice(0, 24) || "Folder";

  const strippedFolders: HomeFolderItem[] = [];
  for (const f of folders) {
    if (f.id === cleanId) continue;
    const rem = f.appIds.filter((id) => id !== appId);
    if (rem.length > 0) strippedFolders.push({ ...f, appIds: rem });
  }

  const newFolder: HomeFolderItem = { id: cleanId, name: cleanName, appIds: [appId] };
  const nextFolders = [...strippedFolders, newFolder];

  const validFolderIds = new Set(nextFolders.map((f) => f.id));
  const nextOrder: string[] = [];
  let inserted = false;
  for (const id of homeAppOrder) {
    if (id === appId) {
      if (!inserted) {
        nextOrder.push(cleanId);
        inserted = true;
      }
      continue;
    }
    if (id.startsWith("folder-") && !validFolderIds.has(id)) continue;
    if (!nextOrder.includes(id)) nextOrder.push(id);
  }
  if (!inserted && !nextOrder.includes(cleanId)) {
    nextOrder.push(cleanId);
  }

  return { nextFolders, nextOrder, folder: newFolder };
}

/** 将应用移入指定文件夹（从旧文件夹或顶层移出；源文件夹变空则自动解散） */
export function moveAppToFolder(
  folders: HomeFolderItem[],
  homeAppOrder: string[],
  appId: string,
  targetFolderId: string
): { nextFolders: HomeFolderItem[]; nextOrder: string[] } {
  if (!folders.some((f) => f.id === targetFolderId)) {
    return { nextFolders: folders, nextOrder: homeAppOrder };
  }
  const nextFolders: HomeFolderItem[] = [];
  for (const f of folders) {
    if (f.id === targetFolderId) {
      const nextAppIds = f.appIds.includes(appId) ? f.appIds : [...f.appIds, appId];
      nextFolders.push({ ...f, appIds: nextAppIds });
    } else {
      const rem = f.appIds.filter((id) => id !== appId);
      if (rem.length > 0) nextFolders.push({ ...f, appIds: rem });
    }
  }
  const validFolderIds = new Set(nextFolders.map((f) => f.id));
  const nextOrder = homeAppOrder.filter((id) => id !== appId && (!id.startsWith("folder-") || validFolderIds.has(id)));
  if (!nextOrder.includes(targetFolderId)) nextOrder.push(targetFolderId);
  return { nextFolders, nextOrder };
}

/** 将应用从文件夹移回桌面网格（若文件夹变空则解散文件夹并由该应用接替原槽位） */
export function removeAppFromFolder(
  folders: HomeFolderItem[],
  homeAppOrder: string[],
  appId: string,
  folderId: string
): { nextFolders: HomeFolderItem[]; nextOrder: string[]; dissolved: boolean } {
  const target = folders.find((f) => f.id === folderId);
  if (!target || !target.appIds.includes(appId)) {
    return { nextFolders: folders, nextOrder: homeAppOrder, dissolved: false };
  }

  const remaining = target.appIds.filter((id) => id !== appId);
  const dissolved = remaining.length === 0;
  const nextFolders = dissolved
    ? folders.filter((f) => f.id !== folderId)
    : folders.map((f) => (f.id === folderId ? { ...f, appIds: remaining } : f));

  const nextOrder: string[] = [];
  let inserted = false;
  for (const id of homeAppOrder) {
    if (id === appId) continue;
    if (id === folderId) {
      if (dissolved) {
        nextOrder.push(appId);
        inserted = true;
      } else {
        nextOrder.push(folderId);
        nextOrder.push(appId);
        inserted = true;
      }
      continue;
    }
    if (!nextOrder.includes(id)) nextOrder.push(id);
  }
  if (!inserted) nextOrder.push(appId);

  return { nextFolders, nextOrder, dissolved };
}

/** 重命名文件夹 */
export function renameFolder(folders: HomeFolderItem[], folderId: string, nextName: string): HomeFolderItem[] {
  const clean = nextName.trim().slice(0, 24);
  if (!clean) return folders;
  return folders.map((f) => (f.id === folderId ? { ...f, name: clean } : f));
}

/** 解散文件夹并将全部应用恢复到原文件夹位置 */
export function dissolveFolder(
  folders: HomeFolderItem[],
  homeAppOrder: string[],
  folderId: string
): { nextFolders: HomeFolderItem[]; nextOrder: string[] } {
  const target = folders.find((f) => f.id === folderId);
  if (!target) return { nextFolders: folders, nextOrder: homeAppOrder };
  const nextFolders = folders.filter((f) => f.id !== folderId);
  const freedSet = new Set(target.appIds);
  const nextOrder: string[] = [];
  let inserted = false;

  for (const id of homeAppOrder) {
    if (id === folderId) {
      for (const appId of target.appIds) {
        if (!nextOrder.includes(appId)) nextOrder.push(appId);
      }
      inserted = true;
      continue;
    }
    if (freedSet.has(id)) continue;
    if (!nextOrder.includes(id)) nextOrder.push(id);
  }
  if (!inserted) {
    for (const appId of target.appIds) {
      if (!nextOrder.includes(appId)) nextOrder.push(appId);
    }
  }
  return { nextFolders, nextOrder };
}

/** 卸载外部应用时从文件夹及排序数组中清理该应用（若文件夹变空一并解散） */
export function pruneAppFromFolders(
  folders: HomeFolderItem[],
  homeAppOrder: string[],
  appId: string
): { nextFolders: HomeFolderItem[]; nextOrder: string[] } {
  const nextFolders: HomeFolderItem[] = [];
  const removedFolderIds = new Set<string>();
  for (const f of folders) {
    const rem = f.appIds.filter((id) => id !== appId);
    if (rem.length > 0) {
      nextFolders.push({ ...f, appIds: rem });
    } else {
      removedFolderIds.add(f.id);
    }
  }
  const nextOrder = homeAppOrder.filter((id) => id !== appId && !removedFolderIds.has(id));
  return { nextFolders, nextOrder };
}
