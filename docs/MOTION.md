# CoraOS 动效规范 ·「有重量的弹簧」

> 焦点像被手指轻轻托起的玻璃片；启动应用像从图标里推开一扇门。
> Token 源文件：[`TVWebUI/src/system/motion/tokens.ts`](../TVWebUI/src/system/motion/tokens.ts)

## 1. 原则

1. **一切位移皆弹簧**：位移、缩放统一使用弹簧，禁止 `linear`；透明度变化使用 `ease.out`。
2. **动效有因果**：每个动效都必须对应一个用户输入或内容变化，不做无意义的装饰循环（空闲呼吸和 Ken Burns 除外，它们表示“系统是活的”）。
3. **快进慢出**：响应输入的动效在 200ms 内到位，背景/环境类动效放慢到 600–900ms。
4. **只动合成层属性**：只动画 `transform / scale / translate / opacity / filter / clip-path`，不动画布局属性。

## 2. Motion Token

| Token | 参数 | 时长感受 | 用途 |
|---|---|---|---|
| `spring.focus` | stiffness 420 · damping 30 · mass 0.9 | ≈180ms，轻微过冲 | 焦点放大/抬起 |
| `spring.move` | stiffness 300 · damping 34 | ≈260ms | 行列滚动、首页上推 |
| `launchTiming.open / close` | 560ms / 460ms · `ease.launch` cubic-bezier(.22,.9,.24,1) | 一条连续减速曲线 | 图标 ↔ 全屏共享元素转场（单一 progress 时间轴） |
| `spring.sheet` | stiffness 260 · damping 30 | ≈350ms | Sheet、抽屉、Toast |
| `ease.out` | cubic-bezier(.32,.72,0,1) 320ms | — | 淡入淡出 |
| `duration.ambient` | 900ms ease-in-out | — | 环境光 |
| `duration.kenBurns` | 14s 往返 | — | Top Shelf 背景缓推 |
| `duration.shelfAutoAdvance` | 8s | — | Top Shelf 轮播 |

CSS 侧对应 `--ease-spring`（`cubic-bezier(.2,.9,.25,1.06)`，带轻微过冲）与 `--dur-focus: 260ms`。

## 3. 动效清单

| # | 名称 | 触发 | 表现 | 实现 |
|---|---|---|---|---|
| 1 | 焦点抬起 | 焦点进入 | scale 1 → 1.12，阴影 rest → focus，镜面高光淡入 | CSS `scale` + `.specular` |
| 2 | 视差倾斜 | 遥控器手指位置 / 鼠标 | 最大 ±8° 倾斜；图层按 depth 反向位移（前景 16px） | `useParallax` → `--tx/--ty` |
| 3 | 空闲呼吸 | 焦点停留 3s 无输入 | 1.5s 内渐入极轻微利萨如漂移（幅度 0.3） | `useParallax` |
| 4 | 边界回弹 | 焦点到达边界仍按方向键 | 朝该方向位移 12px 后弹回（320ms） | `FocusEngine.onNudge` + WAAPI `translate` |
| 5 | 名称浮现 | 图标获焦 | 名称从上方 10px 落下并淡入 | CSS |
| 6 | 应用启动 | 选择图标 | 全屏卡片以 transform 从图标矩形放大（圆角反向补偿保持正圆）；首页 scale 1→.94 + 黑色压暗 0→.6；闪屏在 p .30–.72 淡出、内容在 p .38–.80 淡入 —— 全部绑定同一条 progress | `AppHost` + `launchTiming.open` |
| 7 | 应用返回 | Back / Home | 同一时间轴反向播放，收回到启动时记录的图标矩形，焦点留在原图标 | `AppHost` + `launchTiming.close` |
| 8 | Top Shelf 切换 | Dock 焦点变化 / 轮播 | 剧照交叉淡入 600ms；文字逐行上浮 14px，错峰 40ms | `TopShelf` |
| 9 | 首页上推 | 焦点进入第二行 | 网格 `spring.move` 上推；Top Shelf blur 24 + 透明度 .28 | `HomeScreen` |
| 10 | Sheet | 打开/关闭 | 从底部升起（`spring.sheet`），背景压暗 | `<Sheet>` |
| 11 | Toast | 系统通知 | 顶部胶囊弹出，1.8s 后收回 | `SystemRoot` |
| 12 | 播放反馈 | 播放/暂停、快进 | 中心图标闪现放大淡出；±15s 提示从侧边滑入 | `Player` |

### 3.1 为什么启动/返回不用弹簧

转场由一条 `progress (0↔1)` 驱动多个元素。弹簧的收尾长尾（位移已接近终点但仍未 settle）会让依赖“动画结束”的后续环节被推迟，在中段形成可感知的停顿。因此转场使用**固定时长的指数减速曲线**，交叉淡入按 progress 区间映射，而不是串联在动画结束之后。

转场的其他保障：
- 图标获焦时预加载应用模块；内容在动画第一帧之前同步挂载（等两帧再开始），避免中途挂载造成掉帧。
- 只动画 transform / opacity（不使用全屏 `filter: blur` 或 `clip-path` 动画，它们每帧都会触发整屏重绘）。
- 应用打开期间首页保持已光栅化（只暂停 CSS 动画），返回时不需要重绘。

## 4. 性能约束

- 同屏 `backdrop-filter` 不超过 3 个；海报卡不使用毛玻璃。
- `will-change` 只加在首页层、网格容器、焦点图标上。
- 视差 rAF 循环只在焦点元素上运行，失焦后回到 0 即停止。
- 应用打开或 web 频道激活时，首页层 `visibility: hidden` 并暂停 CSS 动画。

## 5. Reduce Motion

遵循 `prefers-reduced-motion: reduce`：

- `--tilt-max: 0`，关闭视差和空闲呼吸
- CSS 动画（Ken Burns、极光漂移）只播放 1 帧
- 焦点放大保留，但时长缩短到 120ms
