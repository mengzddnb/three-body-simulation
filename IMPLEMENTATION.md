# 实现说明与原功能对照

## 鼠标视差、柔和光晕与悬停标注

渲染器不再提交轨迹绘制命令，`stats.trailPoints` 恒为 0。浏览器预设关闭 `trailen`；核心默认与轨迹缓冲 API 保留。

鼠标视差默认开启。画布上半区对应正的 `view.ty`，下半区对应负值。视角绕恒星质心转动，质心的投影始终落在视图原点。所有天体使用各自相对质心的三维位置做透视投影，拾取时使用同一组相机轴在给定深度做逆变换。背景星点和星云每帧跟进剩余鼠标偏移的 `1 − exp(−Δt / 0.85)`，其中 Δt 为经过的秒数。拖动旋转镜头时，远近天体都直接使用当前的 yaw 和 pitch。

全天球有 14,000 个随机星点，其中 2,800 个较亮，点核半径最高为 0.78 CSS 像素。`makeHalo()` 按颜色生成并缓存径向渐变纹理。启用“柔和光晕”时，每颗恒星按真实时间独立闪烁，四芒闪光的长度和光晕的半径同步增大、缩小。行星和黑洞光子环的光晕半径分别为投影天体半径的 2.8 和 5.2 倍。背景星点的亮度在生成后固定，时钟与日期的柔光由 CSS 绘制。


`Renderer.getViewCenter()` 从当前 `!body.constrained` 天体计算质量加权质心，不使用积分器的帧初 `simulation.center`。零总质量退回恒星平均位置，无恒星退回原点。`getViewCenterWeight(index)` 提供一致的拖拽补偿权重；行星为 0。投影、拾取、取景、拖动导引与悬停标注均使用该参考点。坐标是世界轴相对位置，不随镜头旋转改变，物理系统质心与约束计算保持原状。

**悬停标注**替代已删除的右侧坐标卡：`pickHover()` 用 `max(20, radius + 8)` 的命中半径（比 `pick()` 的 `max(14, radius)` 更宽松，指针可以停在光环范围内），`setHover(index)` 同时记录 `hoverIndex` 与 `hoverBody` 对象引用，`render()` 每帧用 `bodies.indexOf(hoverBody)` 校正下标，因此删除、并合或顶替索引都不会留下错位标注。绘制内容为：`max(19, radius × 3.5)` 的细圆环（含环内径向 wash、3.2 px 外描边、1 px 细环）、从环缘 `angle = -0.27π`（右侧，越界时镜像到 `-0.73π`）引出的引线、第一行 11 px `Cascadia Code` 等宽的 `[x,y,z]`（`toFixed(2)`，`|v| < 0.005` 记 `0.00`）带 4 px 下划线、第二行 10 px 星名。透明度按指数逼近：进场 `11/s`、退场 `3.4/s`，`< 0.004` 时移除该条目——所以多个天体可以短暂同时残留半透明标注，与参考视频一致。

本文说明浏览器版与实际读取的 [Yos.txt](<D:/桌面/Yos.txt>) 的对应关系，并记录 v3 起的观测层与 v4 新增的**天体结构 API、上帝之手（拖动 / 抛出）与弱场保守 1PN 相对论**。用户操作、控件默认值与范围见 [README.md](<README.md>)。目标是保留原源码兼容路径，同时明确隔离浏览器观测预设、启动页、星云和游戏化纪元规则；不宣称复原未提供的完整 Wallpaper Engine 工程，也不宣称实现了完整的广义相对论或完整的 EIH N 体方程。

## 文件职责与运行方式

| 文件 | 职责 |
| --- | --- |
| [index.html](<index.html>) | 源入口、Account / Password 电源启动页、四组控制台、天体名称行内编辑器、? 解释标记、左下详细观测、纪元 HUD 和说明弹窗 |
| [styles.css](<styles.css>) | 桌面 / 手机布局、壁纸模式、天体列表、相对论卡片与界面样式 |
| [physics.js](<physics.js>) | N 体状态与结构 API（增删改 / hold / release）、三维初态配置与随机采样、原公式与三段引力、弱场保守 1PN 附加项、Yoshida 积分、子步、轨迹循环缓冲、共享输出；也可由 Node 加载 |
| [renderer.js](<renderer.js>) | Canvas 2D 透视投影、深度排序、程序化球体、光晕、确定性星云与自动镜头取景、**拾取 / 逆投影**、选中高亮环与拖动导引线 |
| [app.js](<app.js>) | 浏览器 DEMO_DEFAULTS、预设与参数绑定、启动 / 返回、固定步长时钟、天体管理表单与列表、上帝之手指针逻辑、相对论卡片、纪元观测、输入与诊断 API |
| [epochs.js](<epochs.js>) | 只读天体角色的确定性环境指标、恒乱纪元滞回、文明灭绝 / 复苏与事件 |
| [build.mjs](<tools/build.mjs>) | 用 Node 标准库打包为独立单文件 [三体模拟.html](<../三体模拟.html>) |
| [physics.test.cjs](<tests/physics.test.cjs>) | 物理 / 行为回归与原脚本 VM 对照（26 项） |
| [dynamics.test.cjs](<tests/dynamics.test.cjs>) | 引力倍率、观测初态、实时积分与 source 兼容回归（13 项） |
| [epochs.test.cjs](<tests/epochs.test.cjs>) | 纪元阈值、历史窗口、模拟时钟、危险 / 复苏与输入异常回归（40 项） |
| [initial-state.test.cjs](<tests/initial-state.test.cjs>) | 三维初态原子校验、深拷贝、随机间距 / 退化采样、三维初速与重置回归（80 项） |
| [nbody.test.cjs](<tests/nbody.test.cjs>) | v4 结构 API：增删天体、逐天体编辑、hold / release、恢复默认四体、环带共面圆轨道（20 项） |
| [relativity.test.cjs](<tests/relativity.test.cjs>) | 1PN 开关、c 范围与属性契约、maxSpeedOverC、数值稳定与回归（6 项） |
| [verify-relativity.cjs](<tests/verify-relativity.cjs>) | **独立验证脚本**（非断言套件）：只经冻结 API 驱动模拟，用独立 RK4 与解析式对照进动、守恒量与 1/c² 标度（11 项 check） |
| [browser.test.mjs](<tests/browser.test.mjs>) | 无外部依赖的 Chromium DevTools Protocol 真实浏览器 QA（58 项 check，本轮 58/58 PASS） |
| [ui-contract-probe.cjs](<tests/ui-contract-probe.cjs>) | 界面契约探针：DOM id、文案诚实性、导出表面、手动坐标排布（24 项 check） |
| [pointer-path.test.cjs](<tests/pointer-path.test.cjs>) | 从 app.js 源码抽取指针监听器 + `godDrag` 状态机 + `godHand` 表面，在 stub DOM 上执行真实事件序列（20 项 check，**接线层验证，不是真机验证**） |

应用使用按顺序加载的 classic scripts，不使用 ES module、CDN、远程字体、资源下载或包管理器。物理状态使用 JavaScript Number（双精度浮点），加速度、轨迹及回滚缓冲使用 Float64Array；“精度滑条”指子步数，不是 Float32 / Float64 切换。源入口与独立单文件都可经 `file://` 打开。浏览器只负责运行页面，Node 仅用于构建及开发验证；页面外链不参与运行。

## 功能对照

| 功能 | 所给源码 | 浏览器处理 |
| --- | --- | --- |
| 原属性 | 13 slider、4 color、2 checkbox，共 19 项 | 核心 DEFAULTS、键名与范围保留；浏览器 DEMO_DEFAULTS 的差异单独列明；v4 的 relativity / lightSpeed 以**不可枚举**属性附加，不破坏 19 项契约 |
| 天体数量 | 固定四个天体（三恒星 + 一约束天体） | v4 起为**任意数量**（核心上限 64）：addBody / addBodies / removeBody / setBody / resetToDefaultBodies；索引 1–4 仍映射原 19 项参数 |
| 初始位置 | 三恒星三角形排列、第四天体偏离原点 | preset 保留 source / figure8 / bound 初态，默认 figure8；新增 manual / random 四体 XYZ，只定义起始位置，不改积分力；第 5 个及之后的预设天体落在 XZ 环上 |
| 初速度 | 每分量 `Math.random() - 0.5` | source 保留 12 次随机取样；观测预设采用尺度匹配的束缚初态，扣除 COM 总体速度；新增天体的环带圆周速度在 XZ 平面内与半径垂直 |
| 引力常数与积分系数 | 原 G 与舍入的 Yoshida 1990 系数 | source 使用原 G；倍率扩展令 GEff = G × gravityMultiplier；不换 RK4，不改变系数精度 |
| 引力软化 | 三段吸引力、距离下限 | 保留全部分支与外边界跳变；不新增斥力防撞 |
| 第四天体约束 | 超出 bz 后指向质心，前三体不受对应反作用力 | 保留，并对**所有 constrained 天体**生效；解析约消被约束天体质量以支持零质量 |
| 相对论 | 无 | v4 新增可选的逐对相对二体 1PN 保守修正（见下文）；**不是完整 EIH N 体方程**，不含三体交叉耦合项、辐射反作用、强场与光线偏折 |
| 交互 | 无可视化拖动 | v4 新增上帝之手：拾取、hold、按深度平面拖动、按最近窗口速度抛出；镜头与物理互不代偿 |
| 质心 | 四个天体按质量加权；总质量 0 返回原点 | 保留；1× 与 >1× 时序详见下文 |
| DD | 帧初检测是否有天体超限，写入 cfw | 仅显示警报且继续演算；没有自动重置 |
| 重置 | rst 请求复位位置、随机速度与轨迹 | 页面按钮 / R 按已应用初态模式重建；手动复用坐标、随机重新采样；保留共享 rst 请求入口与当前参数 |
| 轨迹 | 每次 update 取样、渐隐缩放、共享视角旋转 | 改为每逻辑帧取样；循环缓冲管理；长度变化保留最新点 |
| 轨迹开关 / 初态 | 开启时重建，初始预填大量重叠粒子 | 关闭时隐藏 / 停采样，重新开启清空历史；初始化 / 重置不预填点 |
| 质量与颜色更新 | 初始化复制到 bodies；重置同步段被注释 | 设置变化立即同步到天体，颜色也重绘现有轨迹 |
| rxz | 从外部共享 tx、ty 获取视角，先 X 后 Y | 浏览器补充输入；缺失 / NaN / Infinity 角度回退为 0；不改变物理状态 |
| 共享字段 | 质心、相对坐标、轨迹 / 越界 / 重置 / 视角字段 | 在独立模拟对象的 shared 中保留；不假设未提供脚本仍存在 |
| 显示资产 | 引用了模型与外部场景对象，完整资产未提供 | Canvas 程序化球体、行星纹理、光晕、渐隐点、选中环、拖动导引线；不是原材质逐像素复制 |
| 浏览器扩展 | 原脚本未提供完整独立页面 | 预设、引力倍率、一个精度滑条、启动页、暂停 / 速度、自动镜头取景、星云、时钟、纪元与文明、天体管理、上帝之手、1PN 卡片；均明确标识为新增 |

原文件中的 `rr` 引用没有对应声明，且未参与有效计算；不因此编造新的“原参数”。其余场景脚本、模型、材质与外部联动不能从本次单个源文件推定。

## 兼容性隔离与观测策略

[physics.js](<physics.js>) 的 19 项 `DEFAULTS` 与 `new Simulation()` 默认行为仍为 source / 引力倍率 1；新增第三个构造参数 `dynamics`，不要求旧调用方改变代码。source 的 1× 时序仍可与原脚本 VM 对照。页面选择 source 恢复原 19 项值、精度 1×、速度 1×，并禁用引力倍率输入、锁为 1；此锁是浏览器兼容模式策略，核心 API 仍可显式设置倍率。

**19 项可枚举契约**：legacy 回归与独立 VM fixture 用 `Object.keys(DEFAULTS)` / `Object.keys(RANGES)` 逐项比对，因此 v4 的 `relativity`（默认 false）、`lightSpeed`（默认 10，`RANGES.lightSpeed = [0.05, 50]`）用 `Object.defineProperty` 在 `Object.freeze` 之前声明为**不可枚举**。它们仍是正式属性：`PROPERTY_KEYS = Object.getOwnPropertyNames(DEFAULTS)` 可枚举到，`setProperty` / `snapshot()` / 构造参数都能读写。改动这两个键的可枚举性会直接破坏 legacy 对照，属于有意约束。

[app.js](<app.js>) 明确以 `new Simulation(DEMO_DEFAULTS, random, { preset: 'figure8', gravityMultiplier: 10000 })` 创建默认观测。DEMO_DEFAULTS 仅改 ras = 0.06、ky = 0.12、bz = 3.2；color1 = [0.83, 0.90, 0.95]、color2 = [0.95, 0.49, 0.24]、color3 = [0.94, 0.73, 0.48]、color4 = [0.34, 0.64, 0.90]，其余原属性不变。引力倍率范围 1～100000，默认 10000；**三段引力所有分支和第四体约束统一乘同一个 GEff**，没有只增强外段或仅做视觉弯曲。

原默认尺度为何看似“乱飞”：以恒星质量 10⁶、距离约 1 的代表性估算，`sqrt(2Gm/r) ≈ 0.01155 ≈ 0.012`；原每轴均匀 [-0.5,0.5) 的三维随机速度 RMS 为 `sqrt(3/12) = 0.5`，约 40 倍于此逃逸速度。此处是量级举证，不是对每个瞬时多体位置的精确逃逸判据。新版把有效引力提高并按它生成初速，不隐藏原模式的散逸。

### 观测预设仅生成初态

- `figure8` 的三星位置为 [-0.97000436, 0.24308753, 0]、[0.97000436, -0.24308753, 0]、[0,0,0]。令 `vunit = sqrt(GEff × 三星平均质量)`，前两星速度 [0.466203685, 0.43236573, 0] × vunit，第三星为它们的 -2 倍。默认等质量的经典八字初态是初始化条件，不是后续轨道约束；用户改质量或接近软化边界后也不强制保持经典八字。
- `bound` 使用原三角形位置，`orbital = sqrt(GEff × 三星平均质量 / sqrt(3))`；平面切向速度系数 0.92，x/y 各加 ±0.08 × orbital 扰动，z 加 ±0.02 × orbital 扰动。目标是旋转且初始束缚的混沌配置，而非原先不匹配引力的随机速度立方体。
- 两观测预设的行星 radius = 2.6、z = 0.025，随机相位范围 ±0.06 rad。调用真实三段加速度求三星合力的向内径向分量 `ar`，切向速率 `0.98 × sqrt(ar × radius)`，并给小 z 初速 `0.015 × velocity`；它是当前非中心势下的近圆初速估算，不保证精确圆轨道。半径从 2.2 提到 2.6 是为了减少外轨行星与混沌三星的交会：实测 24 个种子、4000 帧内 `bound` 预设的行星撕裂由 15/20 降到 7/24，首次撕裂的中位帧由约 1000 推到约 2000，`figure8` 的最近星距中位数由 1.18 升到 1.57。
- **第 5 个及之后的预设天体**由 `placeExtraBodiesOnRing` 放在 XZ 环：`x = 2.6·cos(φ_i)`、`y = 0`、`z = 2.6·sin(φ_i)`，`φ_i = GOLDEN_ANGLE·(i+1)`，速率由**前四个天体总质量**给出，速度同在该平面内（`vx = -sin·speed`、`vy = 0`、`vz = cos·speed`），因此 `v · r = 0` 精确成立。该路径不消耗随机数。
- 最后按质量加权扣除初态 COM 总体速度（总质量 0 时不扣除）。此操作只在观测初始化发生，不在积分中每帧钳速度。
- 后续 computeAccelerations 对全部天体有向配对求引力，反馈实时存在；Yoshida kick 重算当前位置的加速度，没有把天体绑在固定曲线或自动重置回画面。

`estimateNewtonianEnergy()` 用当前有效 G 和 -GEff*m_i*m_j/d 估算初始牛顿能量，帮助诊断束缚初态，**不等于包含原分段软化和单向约束的守恒总能量**。不承诺观测预设永不逃逸、所有修改后都负能量、所有范围组合稳定或能量全程守恒。保留原 4→1 力跳变和约束边界，不把“可控预设”描述成改写原物理缺陷。

## 天体结构 API：添加、编辑、删除、恢复默认

随机新增恒星根据现有星群尺度选择紧凑的候选范围，并兼顾三维距离与屏幕间距。初速度由局部引力与势能估算，含主要切向分量和约 12°～22° 的向内偏角。

同批行星随机选择一颗正质量、非黑洞且未被拖住的恒星作为主星，候选包括本批新恒星。位置围绕主星分配，速度叠加主星最终初速度。相对速度与半径垂直，大小由实际两体相对加速度满足 v²/r 算出，开启 1PN 时求解对应圆周速度修正。主星选择和所有初始状态在添加前完成，无法安排时整批返回提示。后续仍执行完整的多体积分与原行星约束。

天体对象为 `{ id, name, x, y, z, vx, vy, vz, mass, color, constrained, visualScale, held, trail }`；`BODY_KEYS` 列出可写字段。所有写入先经 `normalizeBodyPatch(patch, strict)` 校验，**先验证后提交**，非法输入抛出而不会留下半更新状态：

| 字段 | 校验 |
| --- | --- |
| `x, y, z` | 有限数且 ∈ [-20, 20]，否则 `Body positions must lie within [-20, 20]` |
| `vx, vy, vz` | 有限数且 ∈ [-20, 20]，否则 `Body velocities must lie within [-20, 20]` |
| `mass` | 夹到 [0, 1e8] |
| `color` | 3 个有限分量，夹到 [0, 1]，否则 `Invalid RGB color` |
| `visualScale` | 夹到 [0.25, 4] |
| `name` | 非空字符串 |
| `constrained, held` | 强制 Boolean |
| 未知键 | `strict = true` 时报 `Unknown body property: X`（`setBody` 从严格模式写入；`addBody` / `addBodies` 容忍额外键） |

- `addBody(options)` 返回新下标，默认 mass = 1e5、color = [0.6, 0.7, 0.95]、name = “恒星 N”、constrained = false。
- `addBodies(count, template)` 一次添加 1～64 个（`Body count must be an integer within [1, 64]`），用于环带模板：`radius` 默认 `RING_RADIUS = 2.6`，`angle = (i + 0.5)·2π/count + GOLDEN_ANGLE·existingCount`，位置 `x = centre.x + radius·cos(angle)`、`y = 0`、`z = centre.z + radius·sin(angle)`，`circular` 默认 true 时速度 `vx = -sin(angle)·speed`、`vy = 0`、`vz = cos(angle)·speed`，`speed = sqrt(GEff·totalMass/radius)`。**该路径不消耗 random()**，因此确定性种子不受添加操作影响。
- `removeBody(index)` 删除并返回 true；越界报 `Body index out of range`，删到只剩一个报 `Cannot remove the last remaining body`。存活天体的 id、轨迹与速度不变。
- `setBody(index, patch)` 逐字段更新（严格键检查）；`holdBody(index, held = true)` 标记 hold；`releaseBody(index, velocity)` 写入速度并把三分量夹到 [-20, 20]（非有限报 `Body velocity must be finite`）。
- `resetToDefaultBodies()` 还原恒星 A / B / C 与受约束行星 D，重置 id 计数并按当前属性镜像 mass1–3 / fourthMass / color1–4，随后 `reset()`。
- 任何结构变化都经 `refreshStructure()`：重建加速度与回滚缓冲、质心、`cfw` / `maxDistance` 标志、shared 坐标字段与属性镜像，并清理多余的 shared 键（如删掉第 4 个天体后不再保留 `xx4`）。`bodyCount` / `roles`（starIndices、planetIndices、planetIndex = 第一个受约束天体或 -1）都由当前天体数组派生。

**环带圆周速度的修复（v4 回归点）**：早期版本把 XZ 平面上的环位置配了 XY 平面上的“圆周速度”，`v` 与 `r` 不垂直，所谓圆周预设实际给出偏心轨道。现在位置与速度同在 XZ 平面，`v · r = 0` 精确成立；[nbody.test.cjs](<tests/nbody.test.cjs>) 的 `observable presets put extra bodies on a coplanar circular ring` 断言 `vy === 0`、`vz = cos(angle)·speed` 与 `v · r ≈ 0`，是该修复的回归测试。`addBodies` 与 `placeExtraBodiesOnRing` 两条路径都已对齐，界面侧的 `ringPoint` / `tangentialVelocity` 也使用同一 XZ 约定。

**界面映射（[app.js](<app.js>) 的 `bodySpecs` / `addBodySpecs`）**：数量 1～16；类型映射 `constrained`；质量夹到 [0, 1e8]；颜色接受取色器十六进制；环带坐标用 `ringPoint`（相对 `sim.center`、半径 2.6、y = center.y、`angle = ringPhase + i·2π/count`），随机坐标用 `randomPositions`（±3 立方体、两两间距 ≥ 0.6、每体最多 96 次尝试、越界丢弃、失败回退环带点）。当待添加天体的参数完全一致（环带 + 圆周）时走物理核心的 `addBodies(count, spec)` 一次提交，其余组合逐个 `addBody`。列表行直接写回颜色与质量；`index 3`（第 4 个天体）的质量上限沿用原行星上限 1e3，其余为 1e8；天体数 ≤ 1 时禁用删除。
界面侧的 `addStar` / `addStars` 是与物理同语义的诊断入口（非法输入照常抛出）；列表按钮与 `Delete` 键走 `removeStarSafely`（只 toast、从不抛错，至少保留一个天体），QA 钩子 `removeStar` 则保留与 `removeBody` 一致的抛错语义。任何结构变化（添加、删除、恢复默认四体）都先执行 `clearDragState()`：结束当前拖动并**清除 `held` 标记**——物理 `reset()` 不会清它，否则会留下永远冻结的天体；随后 `afterBodiesChanged()` 重算质心（`sim.center`）、同步加速与回滚缓冲、`updateShared`、列表 / 可用性 / 读数 / HUD。
删除会让后方天体索引左移，`removeStar` 因此同步调整拖动与选中状态：被拖天体索引大于目标则前移一位（绝不悄悄换成旁边那颗星），等于目标则 `cancelBodyDrag(false)`。

## 碰撞、并合、潮汐撕裂与黑洞

`resolveCollisions()` 在 `stepFrame()` 积分完一整帧后调用一次，返回并合次数，事件暂存在 `collisionEvents`，由 `takeCollisionEvents()` 取走。恒星、行星与黑洞都参与，受约束行星也不例外。

**两套半径**，这是本版最容易出错的地方：

| 用途 | 方法 | 公式 |
| --- | --- | --- |
| 绘制 / 光晕 / 拾取 | `bodyRadiusWorld(body)` | `clamp(0.052 × visualScale, 0.014, 0.22)` |
| 接触判定 | `bodyCollisionRadius(body)` | `clamp(0.018 × visualScale, 0.006, 0.06)` |

恒星的外层光晕随闪光扩张和收缩。碰撞判定使用单独的碰撞面，以免把 figure8 / bound 的近距离掠过判为并合。`collisions` 是**不可枚举**属性（默认 `true`），旧契约的 19 个枚举键不变，`setProperty` 走布尔分支，可在测试里整段旁路。

并合规则（`dx² + dy² + dz² ≤ (ca + cb)²` 触发）：

- `total = m₁ + m₂`，`wa = m₁ / total`；位置与速度都按 `wa` / `1 − wa` 加权——位置取质心，速度即总动量除以总质量，**总线性动量严格守恒**。
- 颜色按质量加权；普通并合名称取质量较大者，恒星吞并行星时保留恒星原名；视觉半径按体积相加 `∛(r₁³ + r₂³)`；碰撞半径同样 `∛(ca³ + cb³)`；轨迹清空、删除另一个天体，随后 `refreshStructure()` 重建缓冲与列表。
- **吞噬分支**：`swallowed = aConstrained !== bConstrained`，`starWins = aConstrained && !bConstrained`，`survivor = starWins ? b : a`——存活者永远是恒星。恒星索引更靠后时执行 `bodies.splice(i, 1); i--; break`，以免下一轮跳过或角色错位。事件带 `swallowed / planetName / starName`。
- **文明终结**：每个逻辑步在 `epochTracker.observe()` 之前消费事件。吞噬、行星相碰和潮汐撕裂只在事件影响本步开始时的观测行星（第一颗受约束天体）时调用 `epochTracker.destroy(reason, simulationTime)`；事件用稳定天体 ID 标识，避免索引变化误判。`destroy` 把 `civilization.alive` 置 false、写 `type: 'extinction'` 事件、`_setEra('dead')`，并置 `_destroyed`。`observe()` 在 `_destroyed` 时只推进时钟并原样返回快照，热学判据不再改写纪元；`reset()` 清除该标志。
- **角动量不守恒**：没有自转项，也没有把轨道角动量转成自旋。这是刻意的简化，文档不要写成“守恒”。

行星相碰事件为 `planet-collision`，带双方 `planetIds / planetNames`、位置、速度、颜色、世界半径。两颗行星并合后保持行星角色，不触发恒星黑洞判据。

潮汐半径 `getTidalRadius(planet, star) = min(1.26 × bodyCollisionRadius(planet) × ∛(star.mass / planet.mass), 12 × bodyCollisionRadius(star))`。第一项是洛希极限，取**刚体**系数 1.26（流体近似是 2.44；行星有自身强度时用刚体系数，撕裂距离约减半），使用碰撞核心半径、排除显示光晕；第二项按**宿主恒星的碰撞半径封顶**，因为洛希公式里的质量比在低质量行星上会给出远超恒星本身的距离（质量 10 的行星对 1e6 恒星原本是 2.04，足以吞掉整个宜居轨道）。结果是撕裂只会发生在真正贴近恒星的掠过中：典型恒星（`visualScale = 1`）的撕裂距离约 0.216，约为其画面半径的 4 倍。区域内累积 `dt × clamp((Roche / distance)³ − 1, 0, 3)`，达到 `TIDAL_EXPOSURE_LIMIT = 0.05` 后生成 `tidal-disruption` 事件；离开范围清除暴露。阈值随撕裂区变窄按比例缩小，深掠过的行星才来得及在撞上恒星之前被撕裂而不是被直接吞噬。`tidalStress` 与指向主星的 `tidalDirection` 供渲染器表现拉伸。暴露阈值是观赏性参数；碎屑不独立参与 N 体积分。零质量或被鼠标抓住的天体不参与潮汐破坏；关闭碰撞或重置时清理潮汐状态。

**出生点安全距离** `spawnClearance(planet, star) = max(1.6 × 潮汐半径, 4 × (两者碰撞半径之和))`，由 `requiredSeparation(i, j, minSeparation)` 叠加到随机初态的两两间距上（规则对称，行星与恒星配对才生效）。`generateRandomPositions()` 的拒绝采样与 `generateScatteredPositions()` 的候选打分都用它，因此即使把 `minSeparation` 调到 0.05，行星也不会出生在恒星的撕裂区里或贴着恒星表面。

**撕裂产物——两块更小的行星**：应力满 1 时行星不再整体并入主星，而是 `splitTidalPlanet()` 撕成两块残片（质量各占母体 `0.4 / 0.3`，**合计 0.7 < 1**），差额 `0.3` 作为碎屑吸积进主星。残片视觉半径按 `∛(质量比)` 缩放（更小），其洛希极限因碰撞半径同步缩放而与母体相同；残片生成在 `1.05×` 洛希极限外、沿切向分开，并在该处取绕主星的圆轨道速度（沿用母体轨道切向），因此能作为更小的行星稳定存活而非坠回。吸积碎屑的位置 / 速度由守恒律反解，系统总质量、质心与线动量在撕裂瞬间严格守恒。残片带 `tidalFragment` 标记且**不再二次撕裂**（一次撕裂恰好两块，避免强引力下碎片级联）；母体质量 `< TIDAL_MIN_SPLIT_MASS = 1` 或行星数 `≥ TIDAL_MAX_PLANETS = 16` 时退回整体吸积。`tidal-disruption` 事件保留并带 `fragmentCount`，渲染器照旧播放碎屑 / 流束特效；被观测行星撕裂仍终结文明。`resetSimulation()` 在场景含残片时恢复默认四体（`depleted` 判据含 `tidalFragment`）。

随机行星初态的最小轨道半径由 `spawnClearance(planet, host)` 决定（潮汐半径的 1.6 倍，且至少是两者碰撞半径之和的 4 倍），候选点还要对**所有**恒星（不只是主星）满足同一安全距离。该约束只保证生成时的安全间距；其他恒星的扰动仍可使后续轨道遭遇撕裂。

渲染器通过 `addCollisionEffects(events)` 创建世界空间碎屑、冲击环和潮汐流束，沿用恒星质心与三维投影。潮汐特效有两层：撕裂事件产生沿潮汐轴拉开的碎屑流束，**锚定在宿主恒星的实时位置**上并朝它加速，落到恒星表面即被吸积；行星在撕裂区里（`tidalStress ≥ 0.22`）时还会持续甩出物质流，同样跟随主星并被吸积。特效有寿命和总量上限，使用独立视觉随机序列，不影响物理随机数；`clearCollisionEffects()` 在场景重置时清空，光晕受现有 bloom 开关控制；演算暂停时不发射、不流动。选中与拖动在结构变化后按原天体身份重映射。

恒星坍缩判据 `compactness = total / ∛(ca³ + cb³) ≥ BLACK_HOLE_COMPACTNESS = 1.2×10⁹`，或任一方 `blackHole` 已为 true：

- `a.blackHole = true`；`visualScale = clamp(radius × 0.55 / 0.052, 0.25, 4)`（坍缩收缩 45%），普通并合则用 `radius / 0.052`。
- 名称改为“黑洞 ” + id；事件 `kind` 为 `blackhole`，否则 `merge`。
- `visualScale = 1` 时碰撞半径 0.018，阈值折合 `M ≈ 2.16×10⁷`；随机质量上限 8×10⁷，大质量并合常坍缩。
- 黑洞中心绘制不透光的暗核，周围的光子环带有暖色光晕。打开“柔和光晕”时，环外辉光延伸至天体半径的 5.2 倍。黑洞仍按质点参与牛顿引力与 1PN。见 [renderer.js](<renderer.js>)。

两个无质量测试粒子（`m₁ + m₂ = 0`）互相穿过、不并合，保持积分器调试语义；`collisions: false` 直接 `return 0`。回归见 [collisions.test.cjs](<tests/collisions.test.cjs>)（24 项）：并合质量 / 质心 / 动量精确到 1e-9、`stepFrame` 末尾触发、致密对坍缩且 `visualScale < 0.5`、无质量旁路、`collisions:false` 旁路、属性往返、恒星吞并行星（恒星在前后两种数组顺序）后恒星存活且名字保留、洛希公式与宿主封顶、出生点安全距离，以及随机初态从不让行星出生在撕裂区内。

**对既有测试的影响**：旧契约套件度量的是纯积分器 / 结构 API 与原 VM 的一致性，而碰撞与潮汐是默认开启的扩展层，会让默认四体预设里洛希极限内的行星真的被并合 / 撕裂。因此 `dynamics.test.cjs` 的 `sim()`、`physics.test.cjs` 与 `nbody.test.cjs` 的 `Simulation` 包装类、`ui-contract-probe.cjs` 的 `makeSim()`，以及 `browser.test.mjs` 的纯热学纪元用例都带 `collisions: false`。这是测试夹具的隔离，不是物理默认值改变（应用与 `collisions.test.cjs` 仍默认开启）。

**默认观测行星的质量**：`DEMO_DEFAULTS.fourthMass = 1000`（演示行星质量上限），而非旧契约的测试粒子质量 10。撕裂距离现在按宿主恒星碰撞半径封顶（见上文），质量比不再能把撕裂距离推到整个轨道尺度：质量 10 与质量 1000 的行星对同一颗恒星得到同一个约 0.216 的撕裂距离。`source` 预设仍用 `DEFAULTS.fourthMass = 10` 保留原源码初态；它的行星起始距最近恒星 0.911，在新的撕裂距离之外，不再开局即被撕裂（实测 24 个种子 4000 帧内 0 次撕裂）。`setBody` 的 `BODY_KEYS` 含 `held`，初态坐标控件的读取在天体数不足 4 时返回 0 而不抛错（修复毁灭后 `syncAllControls` 崩溃）。

## 上帝之手：拾取、拖动与抛出

**渲染侧（[renderer.js](<renderer.js>)）**

- `pick(x, y)`：把每个天体投影到屏幕，命中半径 `max(14 CSS 像素, 天体半径)`，返回最近的下标或 -1；相机后方的天体不参与（`project` 在 `depth ≤ 0.15` 时返回 null）。
- `unproject(sx, sy, depth)` 是 `project` 在固定深度上的**精确逆变换**（含 yaw / pitch 与 rxz 逆旋转）。当前拖动路径就是它：`dragTarget` 把指针屏幕位置按该天体当前深度逆投影成世界点（[app.js](<app.js>):853）。渲染器另外导出的 `screenDeltaToWorld(index, dx, dy)` 是同源工具（按 `bodyScreen` 取深度、换算屏幕位移），当前 app.js 已不再调用它。两种换算都让拖动在**天体自己的深度平面**上跟手，镜头与物理互不代偿。
- 选中高亮环：三层圆环（深色描边 + `#86e1c8` 主环 + 外圈虚线环，`ring = max(7, radius + 9)`），并把 `stats.selectionRing` 置 1；拖动导引线：`renderer.dragPath`（世界坐标，最多 90 点）投影后连成橙色虚线（`[7,6]`、`rgba(240,180,124,.85)`），末端连到 `renderer.dragCursor` 并画实心点。

**指针逻辑（[app.js](<app.js>) 的 `godDrag`）**

| 常量 | 值 | 作用 |
| --- | --- | --- |
| `DRAG_START_LIMIT` | 6 px | 超过才由“点击候选”进入拖动 |
| `CLICK_MOVE_LIMIT` / `CLICK_TIME_LIMIT` | 6 px / 350 ms | 位移与时长都小于阈值才算单击选中 |
| `VELOCITY_WINDOW_MS` | 130 ms | 抛出速度取最近窗口内的指针位移 |
| `SAMPLE_LIMIT` | 240 | 拖动采样上限；采样记录的是**指针意图**（未夹取）的世界坐标，天体顶到 ±20 边界后继续甩仍按手的速度抛出 |
| `RELEASE_SPEED_LIMIT` | 20 | 抛出速度上限，对齐 `releaseBody` 的速度值域 [-20, 20]；开启 `relativity` 且 `lightSpeed` 有限正数时进一步取 `min(20, 0.9·lightSpeed)`，避免一次抛出把 v/c 推过 1 |

1. `pointerdown`（左键或触摸）先 `renderer.pick`；命中才记录 pending，否则交回镜头旋转逻辑（右键始终只旋转镜头）。
2. 位移达到 6 px 后 `beginBodyDrag`：`sim.holdBody(index, true)`、同步选中态、清空采样与路径，并记录 `godDrag.screenOffset`（抓取时天体屏幕位置与指针之差），因此天体**不会跳到指针中心**。hold 中的天体在 `drift` 与 `kick` 中都被跳过，即使是高精度子步也不会自己漂移。
3. `pointermove` 用 `dragTarget` 求目标世界点：`desired = 指针 + screenOffset`，`renderer.unproject(desired.x, desired.y, 该天体屏幕深度)`，再对 `(body − sim.center)` 的增量乘**质心补偿** `dragGain` 后写回绝对坐标（`dragGain = 1/(1 − m/M)`，当 m/M ≥ 0.85 时退化为 1，即绝对定位、视图跟随质心、追踪变钝）。写入经 `writeBodyPosition` 夹到 ±20（`setBody` 抛错则走 `physicsUnavailable('setBody', '拖拽天体')` 并取消拖动），因为位置改变会带来深度变化，同一帧按新深度**再收敛一次**。采样与路径同时累积：采样用指针意图（未夹取）的世界坐标，路径最多 90 点。
4. `pointerup`：短按即 `selectBody(index)`（空白处 `selectBody(-1)`）；拖动结束则先补一个松手采样，再取 `[now-130 ms, now]` 窗口（≥2 点、`wallSeconds > 1e-6`）的指针位移，`simSeconds = TIME_SCALE × wallSeconds × dragSpeedMultiplier()`，`velocity = worldDelta / simSeconds`，逐分量按 `releaseSpeedLimit()` 夹取后交给 `releaseBody`，并记录 `godDrag.release = { index, velocity, worldDelta, wallSeconds, simSeconds, speed }`。补采样使“甩一下→停住→松手”约等于 0，而“甩完立刻松手”保留整段手速。`dragSpeedMultiplier() = clamp(settings.speed, 0.01, 1000)`——**暂停时仍按配置的时间倍率换算**，因此“暂停拖动只改变位置”的说法不成立（见文末差异清单）。`pointercancel` / `lostpointercapture` 会取消拖动并释放 hold。
5. 拖动期间删除天体：被拖天体索引大于删除目标时索引前移（跟随同一颗星），等于目标时取消拖动；`clearDragState()` 在重建场景 / 改动天体数组前结束拖动并清 `held`。
6. 诊断对象 `threeBodyApp.godHand` 提供 `pick / beginDrag / moveDrag / endDrag / isDragging / dragVelocity / isPending / lastRelease / history`，便于无浏览器环境下按坐标驱动同一条代码路径。

## 弱场保守 1PN：形式、验证证据与已知局限

开启 `properties.relativity` 时，`computeAccelerations` 在 Newtonian 配对循环与单向约束之后调用 `addRelativisticAcceleration()`（[physics.js](<physics.js>):613-645），**纯附加**到同一加速度数组。关闭时行为与 v3 逐位相同（含开关来回切换）。

### 采用的形式：逐对相对二体 EIH 修正

令 `GEff = G × gravityMultiplier`，`c = properties.lightSpeed`，`c² = c2`，`d = x_i - x_j`，`r = max(|d|, 1e-5)`，`V = v_i - v_j`，`M = m_i + m_j`，`n = d / r`，`η = m_i·m_j / M²`（`M ≤ 0` 时取 0）：

```text
A = [ (1 + 3η)·V² − 2(2 + η)·GEff·M/r − 1.5η·(n·V)² ] / c²
B = −2(2 − η)·(n·V) / c²

a_i += −(GEff·m_j / r³)·d·A  −  (GEff·m_j / r³)·r·B·V
```

即 `a_i += -magnitude·A·d - magnitude·r·B·V`，其中 `magnitude = GEff·m_j / r³`；径向修正与横向修正分开相加。文献里常见的**总**两体 1PN 形式是 `a = -(GEff·m_j/r³)·d·(1 + A) - (GEff·m_j/r³)·r·B·V`；本项目只加修正项，因为 Newtonian 部分已由三段软化力给出，若直接使用含 `(1 + A)` 的整式会把牛顿项翻倍（实测会得到 `2 + A` 而不是 `1 + A`）——这是实现期被独立数值对照抓到的一处真实错误。`η = m_i·m_j/M²` 让等质量对的修正最强，极大质量比时退化为测试粒子在 Schwarzschild 背景中的形式。

**实现选择**

- **逐对反对称**：把 (i, j) 与 (j, i) 相加时 `d`、`V`、`n·V` 同时反号而 `V²`、`(n·V)²` 不变，于是 `A` 不变、`B` 反号，径向与横向修正都严格反号；作用力分别正比于 `m_j` 与 `m_i`，牛顿动量按构造精确守恒（实测相对漂移 1.19e-15）。
- **1PN 项一律使用未软化的 1/r**，Newtonian 项继续走原三段软化律（`ras` / `kSoft`）。软化与 1PN 不对易，这里明确选择“修正项不受软化影响”，以保证它与被独立 RK4 验证过的公式逐项一致；重叠天体的 `r` 仍有 1e-5 下限保护。
- **不含 EIH 三体交叉项**（`a_B` 耦合项，形如对第三体的 `Σ G·m_k/r_ik` 项）：本实现是逐对相对二体形式之和，**不是完整 EIH N 体方程**。省略后仍保持逐对反对称，这是刻意的简化。
- **与约束、hold 的关系**：约束力仍是单向人为项（无反作用力），1PN 不修改它；hold 中的天体不参与 `drift` / `kick`，拖动期间不受积分影响。
- **数量级约定**：`lightSpeed` 是可调的模拟单位速度，不是 SI 光速。默认 `c = 10` 使出厂场景 `v/c ≲ 0.05`，即默认状态下 1PN 修正很小；进动系数是 **6π**，不是 3π。

### 系数相容性与独立验证证据

1. **系数相容性（与 η 无关）**：三个修正系数为 `c1 = 1 + 3η`、`c3 = -2(2 + η)`、`c4 = -2(2 - η)`，满足恒等式 `2·c1 + c3 - 2·c4 = 6`，与 `η` 无关。独立验证代理在 `c² = 1e6`、`η = 0.05 / 0.09 / 0.1875 / 0.25` 下拟合轨道得到同组系数（5–6 位一致），且残差随 `c²` 严格按 `1/c⁴` 缩放——说明残差是真正的**下一阶**项，而不是模型缺陷。
2. **近日点进动**：[verify-relativity.cjs](<tests/verify-relativity.cjs>) 11/11 全 PASS。c = 0.3 实测 1.8531e-2 rad/orbit，解析 `6πGM/(a(1−e²)c²) = 1.8638e-2`（**−0.57%**）；c = 0.6 实测 4.6530e-3（**−0.14%**）；进动随 `1/c²` 缩放的比值 **3.9827**（期望 4）；近星点 LRL 模长偏差 **0.001%**。
3. **独立 RK4 交叉校验**：另一套自写 RK4（`dt = 周期/200000`、1.2 个周期窗口）给出 1.8531261e-2，对引擎的 1.8531336e-2，相对差 **4.01e-4%**。
4. **牛顿极限**：关闭 `relativity` 时与 v3 逐位相同（包括开关来回）；牛顿对照进动 **1.041e-13 rad/orbit**（≈0）。
5. **守恒量**：开启 1PN 时牛顿动量相对漂移 **1.19e-15**（无相对论对照 1.85e-15）；naive 角动量 `L = Σ m_i r_i × v_i` 漂移 **1.911e-3**（对照 2.05e-15）。后者不是 bug：1PN 拉氏量对应的 Noether 荷本身带 `O(1/c²)` 修正，用牛顿形式直接计算的角动量与能量会出现**有界的 `O((v/c)²)` 振荡**。因此正确的说法是“**总动量严格守恒**（本实现的构造性质）；naive 角动量与 naive 能量带 O(1/c²) 修正”。
6. **B 项符号的独立验证**：取谐振形式的 Schwarzschild 度规 `g00 = -((1 - M/2ρ)/(1 + M/2ρ))²`、`g_ij = (1 + M/2ρ)^4 δ_ij`，数值微分 Christoffel 符号算测地线加速度再与两体修正比较：残差 **1.3e-3 ～ 2.7e-3**（正是预期的一阶截断量级 `O(M²)`）；把 `B` 反号后偏差达 **120% ～ 160%** 且轨道逆行。

### 已知局限（如实记录）

- 这是**逐对相对二体形式求和**，不含 EIH 三体交叉项。任何地方都不要把它写成“完整 EIH N 体方程”。
- **选型理由（已核实的反例）**：流行的“紧凑 pairwise S-only 逐体闭式”（reboundx / Wikipedia 上那组带 `-4·Σ_{C≠A}` 与 `-Σ_{C≠B}` 系数、且缺少 `-(1/2c²)·G(m_a + m_b)/r` 项的写法）**是错的**：它给出的进动依赖 `η`，在 `η = 0 / 0.09 / 0.1875 / 0.25` 时相对 6π 的比值为 **0.9923 / 1.1147 / 1.2478 / 1.3336**，而正确结果与 `η` 无关（恒等式见上）。因此本移植**不采用该闭式**，而采用已验证的逐对 A/B 形式。
- **守恒律的说法要克制**：在真正的 1PN 方程里牛顿动量 `Σ m_a a_a = 0` 本来就不成立，真正守恒的是**正则动量**；本项目测到的 1.19e-15 是逐对反对称构造带来的性质，**不能当作“EIH 保真度证明”**。
- 解析式 `6πGM/(a(1−e²)c²)` 只在 `1/c²` 一阶意义上成立：实测偏差随 c 增大按 `(v/c)²` 缩小（c = 0.2 / 0.3 / 0.6 分别为 **−1.30% / −0.57% / −0.14%**）；c ≤ 0.2 时 osculating 轨道明显膨胀（naive 能量摆动 **20% / 4.7%**，近星点周期 1.42 / 1.08 倍），这是该公式在 `v/c ≈ 0.14` 的真实行为，**独立 RK4 同样复现**，不是实现错误，因此那里只用于检查符号与 `1/c²` 标度。
- 没有引力波辐射反作用、没有事件视界 / 黑洞物理、没有强场效应、没有引力透镜 / 光线偏折、没有引力时间膨胀；页面的并合坍缩是独立的非 GR 显示层规则，不进入 1PN 公式；只在 `v/c ≪ 1` 与 `GM/(r·c²) ≪ 1` 时可信；`c` 只是归一化光速，滑条 [0.05, 50] 默认 10。

### 界面与属性

卡片为对数刻度：滑条内部是 0…1 的位置，`toSlider = ln(v/min)/ln(max/min)`、`fromSlider = min·(max/min)^pos`，数值框显示 `toPrecision(4)` 并接受 [0.05, 50] 的精确值。读数 `maxSpeedOverC` 取全体天体最大的 `|v| / lightSpeed`（非有限时返回 Infinity，绝不出 NaN），小于 1 时显示 3 位小数，否则 2 位；超过 `MAX_SPEED_WARNING = 0.3` 时加警告类并提示“v/c > 0.3：1PN 前提 v ≪ c 已被破坏”。全 0 速度且 `c = 0` 时返回 0，不触发除零。

## 三维起始位置配置、采样与提交

`#initial-position-section` 位于 01 天体管理内（父级 details 默认打开），仍是可折叠的 sub-details；`Simulation.initialState` 与 `dynamics.preset` 分离：轨道预设仍为 source / figure8 / bound；初态来源 `mode` 默认 **preset**，不是默认随机。`setInitialState(options)` 支持部分字段更新，但先验证候选配置再整体提交；非法模式、非有限 / 越界数值或稀疏坐标数组会抛错，原配置、天体、时钟、轨迹与 RNG 消耗均不变。它**不自动 reset**；`manual` 必须已有或本次提供完整坐标。传入数组复制后保存，`snapshotInitialState()` 和 `snapshot().initialState` 都深拷贝 `positions` 与 `lastPositions`。

| 字段 | 默认 / 有效范围 | 含义 |
| --- | --- | --- |
| `mode` | `preset`；可选 `preset`、`manual`、`random` | preset 走原轨道预设初始化；manual 复用给定位置；random 每次 reset 重新采样 |
| `positions` | `null`；四个完整 XYZ 数组（`bodyCount = 4` 时的 legacy 契约）或 `bodyCount` 组，每轴有限 Number ∈[-20,20] | 拒绝缺项、稀疏数组、字符串、NaN / Infinity；manual 使用，其他模式不作为实际位置 |
| `randomExtent` | 2；[0.5,10] | 随机立方体半边长，每天体每轴从 [-extent,extent] 取样，包含 Z |
| `minSeparation` | 0.35；[0.05,1] | 仅随机初始位置的两两最小欧氏距离 |
| `lastPositions`（只在快照中） | 最近一次 reset 的各天体世界坐标 | 是实际生成的起始值，不是运行中位置；可与未 reset 的新配置不同 |

随机生成按天体逐个拒绝采样，每体最多 **256 次尝试**；行星与恒星配对的间距下限是 `requiredSeparation()`，即 `minSeparation` 与潮汐安全距离 `spawnClearance()` 的较大者。4 体退化时整组回退到立方体内四个交错角点组成的四面体（边长 `2√2 × extent`，即使 extent = 0.5、minSeparation = 1 也满足间距）；一般 N 回退到内接立方体的平面 n 边形，不会无限循环。这个间距不参与加速度或积分，不是碰撞排斥 / 持续安全距离。手动可同坐标；界面在最近起始间距小于 ras 时仅显示重叠 / 激烈近遇提醒。**运行中的相碰由 `resolveCollisions()` 在每帧积分后处理**（见“碰撞、并合与黑洞”），采样间距只约束随机初态。

manual / random 坐标直接写入天体，**不 recenter 世界位置**，质心视图仍由 [renderer.js](<renderer.js>) 的 `body.position - sim.center` 得到。观测模式自定义位置不复用二维 figure8 初速：对每体求 `Phi_i = Σ(j≠i) GEff*m_j / max(ras, distance_ij)`，归一化随机三维方向并乘 `0.45 × sqrt(2*Phi_i)`，然后扣除质量加权 COM 速度；若动能 K 超过 `0.35 × Σ(i<j) GEff*m_i*m_j/max(ras,distance_ij)`，统一缩放全体初速到此尺度。上述操作只在初始化发生，不在飞行中钳位置 / 速度或拉回；全质量 0 时自定义观测初速全部为 0。`initialEnergy` 是 reset 时固定记录的牛顿能量诊断，而非软化模型的守恒能量或永远束缚保证。

source 的自定义位置路径仍调用原 **12 个 `random()-0.5` 速度分量**（按天体数循环），不扣初始 COM 速度；但改变坐标后不能称完整 Yos 原初态。仅在 source + preset 时才恢复原坐标 / 随机初速的兼容初始化。布局、质量或引力变化都可能改变后续轨道，任意 XYZ 不能继续保证经典八字。

页面 [app.js](<app.js>) 的 `positionDraft` 只接收待应用的模式、四组坐标及随机参数；12 个滑条 step = 0.01，数值框 step = any（Number 精度，不量化为百分位），改坐标会把草稿选为 manual。`applyInitialPositions(mode = positionDraft.mode)` 才提交配置并 reset 模拟时钟 / 空轨迹 / EpochTracker，第 1 号文明年龄从 0 开始；保留暂停、质量、颜色、引力倍率、精度和时间倍率。**XYZ 初态控件只在天体数为 4 时启用**：`syncBodyControlsAvailability` 只禁用 `#randomize-positions`、`#apply-positions`、`#restore-positions`、`#position-mode` 与 12 个 `initial-N-axis` 输入；01 的质量 / 位置 / 视觉大小行内编辑器对任意天体数都可用。上方位置来源选择未应用不改变当前模式，R / 电源也不提交草稿：manual 复用坐标但重生初速，random 每次新采样，随后坐标槽从 lastPositions 更新。切换轨道预设和恢复默认会回到 preset；核心 setter / reset 本身不负责页面纪元，应通过页面 apply / reset 接口联动。

## 四组控制台与左下详细观测

[index.html](<index.html>) 的 `#panel > .panel-scroll` 只有四个直接子 `details.control-group`，顺序与内容固定：

| details id | 标题 | 内容 |
| --- | --- | --- |
| `body-manager-section` | 01 天体管理与参数 | `#body-list` 列表（名称 / 颜色 / 恒星或行星标签 / 编辑 / 删除）；`#body-editor` 行内编辑器，选中时插入该行 `.body-item` 内（名称、质量、位置 X/Y/Z、视觉大小）；整宽 `#toggle-add-star` 大按钮展开 `#add-star-form`，内含“调参添加 / 随机生成”两个页签；`#initial-position-section` 三维起始位置；恢复默认四体与天体计数 |
| `basic-controls-section` | 02 基础控制 | 引力与初始轨道、模拟精度、时间倍率 |
| `visual-settings-section` | 03 画面设置 | 光晕与视角、背景星点 / 星云 / 标签 / 时钟等画面开关 |
| `advanced-section` | 04 高级 | 1PN 相对论、引力软化、第四天体约束、DD 与运行边界 |

01 的添加表单 `#add-star-form` 默认 `hidden`；整宽大按钮 `#toggle-add-star` 是唯一入口，点击后展开、`aria-expanded=true`，并把 `#add-star-toggle-label` 改为“收起添加”，按钮内的 `＋`、副文案“调参添加，或随机生成”和 chevron 始终保持。表单内 `#add-mode-manual` / `#add-mode-random` 两个页签分别显示 `#add-star-manual` / `#add-star-random`，切换只改 `hidden`、`aria-selected` 与 `tabIndex`。手动页签的 `#add-star-name` 可选，`bodySpecs()` 会为多个天体追加 1、2…；环带 + 圆周仍走核心 `addBodies(count, spec)` 批量克隆，克隆后用 `setBody(index, {name})` 回写每个名称，避免共用第一个名称。随机页签由 `readRandomAddForm()` 读取 `#random-star-count`（1–16）、`#random-star-type`（mixed / star / planet）、`#random-star-placement`（random / ring）；`addRandomBodies()` 为每颗单独调用 `bodySpecs({count:1, placement:'manual', velocity:'circular', ...})`，因此不会走批量克隆，质量 / 颜色 / 名称逐颗独立。`#restore-default-bodies` 与 `#body-list-status` 放在表单外的 `.body-list-footer` 常驻，因此收起表单时天体计数与恢复入口仍然可见。

01 的列表行显示名称、颜色与类型；每个 `.body-item[role=listitem]` 包住 `.body-row`。`syncBodyEditor()` 用 `BODY_EDIT_KEYS = ['body-mass','body-x','body-y','body-z','body-size']` 把选中天体的当前状态填进行内编辑器，行内按钮在“编辑 / 收起”间切换：点击未选中行调用 `selectBody(index)`，点击当前选中行的“收起”调用 `selectBody(-1)`；画布选中仍走同一 `selectBody(index)`。选中时 `#body-editor` 被 append 到该行 `.body-item` 并紧接 `.body-row` 显示；取消时 hidden 并停靠回 `#body-editor-empty` 之后。`syncBodyList()` 在数量变化、清空列表前先把编辑器移出 `#body-list`，避免被 `removeChild` 连带删除。编辑器头部没有第二个“收起”按钮。名称输入 `#body-editor-name-input` 在 `change` / 回车失焦时经 `applyBodyName()` 调 `sim.setBody(index, {name})`；`cleanBodyName()` 去控制字符、trim、按码点截 24 字，空值回退 `bodyLabel(index, constrained)`。`syncBodyEditor()` 只在输入框不是 `document.activeElement` 时回写，避免每帧 `syncBodyList()` 打断输入。质量、位置与 `visualScale` 通过 `sim.setBody()` 立即写入；`body-size` 只改视觉半径、光晕与碰撞半径，不改质量。没有选中天体时 `#body-editor` 隐藏、`#body-editor-empty` 显示提示。面板内容会远超视口高度，`.panel` 因此设了 `overflow:hidden`，滚动只发生在 `.panel-scroll`，不会把整个 `documentElement` 撑高或让 `scrollIntoView` 滚走整页。

解释文字不再常驻正文：每个说明被包成 `<span class="help"><button class="help-dot" ...>?</button><span class="help-copy" hidden>原文</span></span>`，原生 `[hidden]` 与 CSS 一起保证不占布局。`initHelpTips()` 在 `document.body` 末尾创建唯一的 `#help-tip[role=tooltip]`（`position: fixed`，避免被 `.panel-scroll` 裁剪），按需写入对应 `.help-copy` 的 HTML，“引力与初始轨道”的 `#dynamics-description` 就是 `.help-copy`，随预设更新。悬停 / 聚焦临时显示，点击固定，再次点击同一圆点关闭；`mouseleave` / `blur` 有 160 ms 延迟，允许指针从圆点移入提示框继续阅读。Esc 与外部 `pointerdown` 关闭，Esc 处理器 `stopPropagation()`，防止同时触发画布的“取消选中”；`summary` 内的点击也阻止默认行为，不展开 / 收起分组。提示框位置以圆点矩形居中、优先上方、放不下转下方，并夹在视口 8 px 内；控制台内的圆点若左侧放得下，会改放在面板左侧，避免长说明遮住控件；窗口 resize 与滚动时重算。

纪元观测不再放在 `#panel`：左下 `#detail-panel`（`aria-label="详细观测"`）显示 `#detail-era`、模拟时间 `#sim-time`、渲染帧率 `#fps`，以及 `#detail-epoch` 内的相对辐照 `#flux-value`、示意温度 `#temperature-value`、日照波动 `#variation-value`、最近恒星 `#nearest-star-value` 与 `#epoch-events` 最近 8 条事件。原左下“积分子步”和“最大质心距离”读数已删除；DD 仍作为 04 高级里的告警阈值存在，只提示越界，不自动复位。`updateEpochHUD()` 同时维护 `#detail-era/#detail-epoch` 与中央 HUD，文明毁灭时状态行显示“第 N 号文明已毁灭”。

## 启动页、壁纸与本地数据

启动时 `precision=16, speed=3, paused=true, started=false`，黑色 Account / Password + 电源页面等待用户启动。Account 是最多 24 字符的观察者名称，启动时去控制字符、裁剪并写回；空白回退“哥白尼”。它只保留在当前页面内存，不写入持久存储。Password 为 readonly 视觉占位，不采集真实密码；form 提交阻止默认导航，既不登录任何服务也不发送数据。

电源调用 startSimulation：重置物理、轨迹和 EpochTracker，然后关闭控制台、进入 cinematic 壁纸并开始运行。returnToStartup 明确暂停，隐藏纪元 HUD、返回启动页；再次启动重新从第 1 号文明观测。H 仅切换壁纸 / 常规界面；左下角“显示控制台”同时退出壁纸并 setPanel(true)，移动鼠标 / 触摸可临时唤出按钮。暂停时模拟、文明和危险持续时间冻结，设备时钟仍更新。

画面默认 distance=9、labels=false、grid=false、stars=true、bloom=true、nebula=true、nebulaStrength=0.72（范围 0.15～1）、showClock=true、showEpoch=true；`autoFrame` 恒为 true 且没有界面开关或 `#cameraDistance` 输入，`view.distance` 只由自动取景写入。时钟与纪元 HUD 位于常规界面容器之外，在 H 壁纸模式仍保留，可分别复选关闭。时钟取设备本地 HH:MM、英文星期和 YYYY-MM-DD，独立于积分时间。所有设置刷新后恢复默认。

## 原创星云与常开的自动取景

[renderer.js](<renderer.js>) 原生 Canvas 生成确定性 fractal value noise（hash、平滑双线性插值、多层 fbm、云带和尘埃结构），叠加种子固定的 1550 个背景星点。不读取参考截图，不把其中的文字、时钟或行星烘焙为背景，不加载外部图片、CDN 或字体；球体、行星纹理、光晕、选中环与拖动导引线仍是程序化绘制，视觉颜色亮度只是示意。球体精灵按“颜色 + 是否行星”缓存，超过 64 组时整体清空，避免拖动取色器时内存无界增长。

**天体贴图** `makeSprites()` 生成 192×192 的球面贴图：像素按球面坐标送进三维值噪声（`noise3` + `fbm3`），没有接缝和极点拉伸；颜色哈希当作噪声偏移，所以不同颜色的天体地貌 / 斑图不同、同色天体共享贴图。恒星 = 临边昏暗（`.64 + .36 × μ^0.55`）× 米粒组织 × 细密细胞 × 黑子遮罩，中心偏白、边缘偏红，外圈 6% 半径内 alpha 渐隐以融进光晕；行星 = 高度场分出的大陆 / 海洋、极冠、云层与大气边缘，只存反照率。衍射星芒改在星体**之前**绘制，星面纹理不再被加色光斑冲白。绘制半径 `bodyRadius()` 增加可读性下限（恒星 9 px、行星 6 px），只影响显示，不改变 `bodyRadiusWorld` / `bodyCollisionRadius` 与任何物理判定。

autoFrame **始终开启**，根据**所有天体**相对当前质心的最大半径和可用画面尺寸求镜头距离目标，目标限于 3～80（默认 9），并以每绘制帧 0.13 的比例平滑趋近；只修改 view.distance。已删除自动取景开关、镜头距离输入、滚轮缩放与双指捏合：`pointermove` 的双指分支现在只暂停旋转，`pointerleave` / 缩放手势不再影响镜头。C 适应视野与复位视角只调用 `renderer.fit()` 重新取景，不改开关。自动模式受上限限制，不能保证任意轨道都留在屏内。不会改写坐标、速度、引力或偷偷重置模拟。球体投影中心在高度 0.63（手机 0.65），为上方时钟 / 纪元 HUD 留出空间，属于显示布局，不是物理位置。面板打开且宽度 > 600 px 时，投影原点会向右让出面板宽度，避免天体被控制台遮挡。

## 原公式与状态

### source 预设初始化

四个天体的位置分别为：

```text
(0, 1, 0)
(-0.866, -0.5, 0)
(0.866, -0.5, 0)
(0.1, 0.1, 0.1)
```

source + preset 的 12 个速度分量各从 `[-0.5, 0.5)` 随机取值，不扣除初始 COM 总体速度，以保持原时序。质量和坐标未补充天文单位。重新演算保留当前参数、精度、速度，按当前已应用初态模式重建并清空文明；一般保留暂停状态，异常后重置可恢复运行。“恢复默认”恢复浏览器 figure8 / preset 初态 / 10000× 引力 / 16× 精度 / 3× 速度及画面设置，天体数不是 4 时先恢复默认四体。

### 三段引力

令实际间距为 l，`d = max(l, 1e-5)`，`r = ras`，`k = kSoft`，被吸引天体指向引力来源天体的单位向量为 u。完全重合时方向取零向量。加速度幅值取决于**来源质量** m：

```text
G = 6.67430e-11
GEff = G * gravityMultiplier   (source 页面倍率锁为 1)
beta = 3 / (k - 1)
alpha = 1 - beta

a(d) = GEff*m*d / r^3                           d <= r
       (alpha + beta*d/r) * GEff*m / d^2         r < d < k*r
       GEff*m / d^2                             d >= k*r

acceleration = a(d) * u
```

在 `d = r` 内外相接；在 `d = k*r`，中间段的系数左极限为 `alpha + beta*k = 4`，而外段系数为 1，因此保留了 **4→1 的力跳变**。各分支仍指向另一个天体，不是视频简介所说的斥力防撞。1PN 附加项使用未软化的 `1/r`，与此处的软化约定不可交换。

提高子步数仅细分积分，不平滑这处边界，不保证跨边界时仍满足光滑系统的四阶误差性质，也不保证长期混沌轨道一致。

### 约束天体与零质量修复

令 q 为被约束天体到本步采用的质心距离，`M = 前三体质量之和`。当 q 不超过 bz 时不加约束；超过时，加速度方向指向质心，幅值为：

```text
a_constraint = ky * GEff * M * (max(q, 1e-5) - bz)^exy
```

原源码先求 `F = ky * G * fourthMass * M * (distance - bz)^exy`，再除以第四天体质量；同时，对其他天体也进行了约束力除以自身质量的操作。质量为 0 时可能出现 `0 / 0`。移植版直接求约消质量后的加速度，不给前三体附加约束，因而支持零质量测试粒子：

- 质量为 0 的天体受有质量天体吸引，但不反向产生引力、不计入质心权重。
- 质量为 0 的第四天体仍可受到上述约束；这是原正质量公式的质量约消延拓。
- 全部质量为 0 时质心取原点，引力与约束加速度均为 0，天体按已有速度匀速运动。source 初始化仍保留原随机初速；figure8 / bound 的自定义位置初始化速度为 0，不将它描述成随机自由飘动。
- 约束没有给前三体施加反作用力；不把它描述成孤立牛顿系统，也不宣称由此保持总动量或总能量。v4 的约束对**所有** `constrained` 天体生效（角色映射中的行星集合），来源质量仍取前三体质量之和。

### Yoshida 分裂积分

保留原源码的十进制舍入，不改成更高有效位数的常数：

```text
w1 = 1.35120719196
w0 = -1.70241438392
C  = [w1/2, (w0+w1)/2, (w0+w1)/2, w1/2]
D  = [w1, w0, w1]
```

每个子步依次执行 `drift(C[0]) → kick(D[0]) → drift(C[1]) → kick(D[1]) → drift(C[2]) → kick(D[2]) → drift(C[3])`；系数乘以当前子步长。三个 kick 分别按该阶段的位置重算引力，并在每个 kick 前重算加速度（开启 1PN 时包含附加项）。源码的负系数也完整保留；hold 中的天体跳过全部 drift 与 kick。

这是 Yoshida 四阶分裂格式，不是 RK4。由于本模型包含非光滑力边界、单向人为约束、质心更新策略和舍入系数，不能仅凭算法名宣称**严格全局辛性、无误差、永动或保证能量守恒**。

## 时钟、精度与质心时序

原脚本通过 `engine.frametime` 得到该次 update 的推进量：

```text
timeStep = 0.004 * (1.5 * 1000 * engine.frametime / 30)
         = 0.2 * engine.frametime
```

浏览器使用 1/60 s 的固定逻辑步长，RAF 累计正常前台活动时间并绘制。source 1× 时每真实活动秒理论 60 帧，浏览器观测默认 3× 时理论 180 帧；每个逻辑帧总推进量始终约为 `0.003333333333333333`；精度 N 为 `1,2,4,8,16,32,64,128` 时，运行 N 个完整 Yoshida 子步，每步长度 `0.2 / (60*N)`。**总步长不变**，不是减慢演算、换算法或增加轨迹采样。代价是每帧计算量随 N 与天体数（配对数为 O(N²)，开启 1PN 时逐对同样计算）增长，这正是高精度下拖动跟手程度下降的原因。

质心 COM 包含**全部天体**，并区分积分内部和帧级输出：

1. 每个逻辑帧开始计算一次 COM、检查 DD，将这一 COM 保存为帧级参考。
2. **1×**：唯一子步的全部三个加速度阶段均使用帧初 COM，保留所给源码的时序。
3. **>1×**：第一子步使用帧初 COM；后续子步在子步开始时从当前状态重算 COM，但该子步的三个加速度阶段内冻结这一 COM。不是每个 kick 都重算质心。
4. 本帧轨迹点、天体显示坐标、`zxx/zxy/zxz` 和相对坐标导出**仍相对于整逻辑帧初的 COM**；不会被后续子步 COM 替代。DD 同样按帧初状态报告；碰撞检测发生在整帧积分之后（`stepFrame` 末尾调用 `resolveCollisions()`），不是每个子步。

时间倍率通过累计活动时间改变逻辑帧数量，不改变每帧模拟步长。source 切换时精度 1×、速度 1×，为 0.2 模拟秒 / 真实活动秒；figure8 / bound 切换时精度 16×、速度 3×，为 0.6 模拟秒 / 真实活动秒。128× 只改变子步数，不改变这个时标。每次 RAF 最多处理 120 个逻辑帧，未用完的正常短间隔累计量留待后续处理；不据此承诺机器负载下始终达到理论速度。上帝之手的抛出换算使用同一个 `TIME_SCALE` 与当前时间倍率，因此暂停只影响“时钟是否自己走”，不会把抛出速度变成 0。

### 暂停与异常

- 手动暂停清空累计量；继续后从新的时间基准开始，不补算暂停时间。
- `document.hidden` 时停止推进；隐藏 / 恢复都会重置时间基准与累计量。后台时间不追赶，手动暂停状态不会因返回前台而被取消。
- 活跃页面两次 RAF 间隔 **>0.5 s** 视为响应中断：明确切换到暂停、清空累计量并提示点击继续。**该中断时间被丢弃，不声称仍然追赶墙钟时间。**
- 子步出现非有限位置或速度时，回滚所有天体到本逻辑帧开始的有限状态，积分计数也回滚；该帧不增加 simulationTime、frameCount 或轨迹点。随后记录 fault、显示异常并暂停，保留最近完整的有限物理帧，不暗中钳制力或自动重置。任意范围内参数的组合并不都保证数值稳定；重新演算可清除 fault，降低约束或提高精度仍需用户判断。
- DD 越界不是数值 fault，只设置 `cfw` 并警报，继续演算。

## 轨迹与旋转

每个天体使用定长 Float64 循环缓冲。每成功逻辑帧追加一次积分后的位置减去**帧初** COM，精度不会增加点数。容量 200 覆盖约 `200 × 0.2 / 60 = 0.667` 模拟秒；source 速度 1× 下约 3.33 真实活动秒，观测默认 3× 下约 `200/180 = 1.11` 真实活动秒。倍率改变墙钟长度，精度不改变采样数和模拟长度。

- 最新点年龄为 0，透明度从 1 向 0 衰减；尺度从 trailStartSize 向 trailEndSize 线性变化。物理尺度经浏览器透视投影和可见尺寸限制后绘制，不是原模型的原生尺度逐像素复制。
- 缩短容量保留最新的点，扩大容量保留全部有效历史，不补造缺失点。
- trailen 关闭时隐藏旧点并停止取样；重新开启才清空历史，从新的采样开始。
- 初始化和任何重置使用空轨迹，不再预填源脚本中同一位置的大量叠加粒子。
- 更改颜色立即作用于天体和现存轨迹；更改质量立即作用于加速度与质心。
- 添加天体时为新天体创建自己的轨迹环；删除天体时其轨迹随之消失，其余天体的轨迹不受影响。

rxz 的源码旋转为先 X 后 Y，`angleX = -9*ty°`、`angleY = 9*tx°`，Z 角为 0；非有限角度输入回退为 0。鼠标位置映射 tx、ty 到 [-3,3]，对应各轴约 ±27° 的视差。自由拖动视角是其后的额外显示旋转，镜头缩放也只影响显示，不改变积分状态；命中天体的拖动走上帝之手路径，不旋转镜头。

## 纪元与文明：只读的游戏化状态机

[epochs.js](<epochs.js>) 的 EpochTracker 只读取天体、不修改任何物理属性，也不调用随机数、设备时钟或使用积分子步数。浏览器仅在成功 stepFrame 后以 sim.simulationTime 调用 observe，并传入 `sim.roles` 角色映射；暂停、后台隐藏和失败回滚不会推进这套状态。重置、切换预设或电源重启同时 reset。

**角色映射（v4）**：`resolveRoles(bodies, roles)` 要求 `starIndices` 为非空整数数组、`planetIndex` 为有效下标；行星集合取 `planetIndices`（缺失时退化为 `[planetIndex]`），并校验与恒星的互斥性，任一不合法则返回 null。映射不可用时 `measure` 回退到 legacy 默认（`bodies[0..2]` 为恒星、`bodies[3]` 为行星，且要求至少 4 个天体）。因此新增恒星会**真实参与**辐照与近星判定，而辐照采样点始终是映射里的主行星（第一个受约束天体）；删掉受约束天体后，只要仍有 ≥4 个天体就会退回 legacy 角色，否则指标无效并回到“观测中”。

### 指标与全部规则参数

`L_i = (max(m_i,0) / 10⁶)^3.5`，`F = Σ L_i / max(d_i,0.02)^2`；零质量不发光，即使重合也不产生辐照。最近恒星距离使用真实距离（包含零质量天体的位置），不会拿 0.02 的辐照距离下限掩盖近星风险。`referenceFlux=1`，示意平衡温度 `T=278×F^0.25 K`，与画面配色无物理光谱绑定。异常大值使用有限饱和与必要的 log 回退，避免指标 Infinity。阈值比较只容忍机器舍入边界，不扩大宜居范围。

**referenceMode（应用层选择）**：`new EpochTracker({ referenceMode: 'scene' })` 时先取最亮恒星光度 `Lmax`，令 `relᵢ = (Lᵢ/Lmax) / (L̄/Lmax)`（`L̄` 为场景平均光度），再 `F = Σ relᵢ / max(dᵢ,0.02)²`；等距对称场景下 `Σ relᵢ = n`，与绝对模式在 10⁶ 质量处恒等，但质量整体放大或缩小不再改变示意温度。默认 `'absolute'` 完整保留上表公式，`tests/epochs.test.cjs` 既有用例不变；新增用例覆盖「随机质量下仍为恒纪元」「质量整体 ×40 时 F 不变」「零质量恒星不发光」。`app.js` 构造 tracker 时传 scene 模式，因为 `randomizeStars()` 每次开始都会把恒星质量换到 2×10⁵～8×10⁷。

| EPOCH_RULES 参数 / 流程 | 数值或条件 |
| --- | --- |
| yearsPerSimulationSecond | 10，即 0.1 模拟秒 = 1 演示年 |
| sampleInterval / windowSeconds | 至少 0.05 秒采一次真实样本；滚动保留 1.2 模拟秒 |
| minimumObservationSeconds | 至少 2 个样本，且最旧到最新跨度 ≥0.3 秒 |
| stableFluxMin / Max | 进入恒纪元的当前 F ∈[0.6,1.8] |
| stableVariationMax | 滚动辐照变异系数 CV ≤0.18 |
| stableCandidateSeconds | 严格宜居候选连续 0.25 秒才进入恒纪元 |
| stableExitFluxMin / Max | 已有恒纪元允许 F ∈[0.5,2.0] |
| stableExitVariationMax | 已有恒纪元允许 CV ≤0.28 |
| chaoticCandidateSeconds | 不再满足留存条件连续 0.10 秒后转乱纪元 |
| closeStarDistance | 最近恒星距离严格 <0.22 为坏状态，不能进入 / 保留宜居 |
| extinctionFluxMin / Max | F 严格 <0.2 或 >4 为极端危险 |
| extinctionStarDistance | 最近恒星距离严格 <0.18 为极端危险 |
| extinctionSeconds | 极端危险连续 0.25 秒才灭绝 |
| recoverySeconds | 已有恒纪元且严格宜居连续 0.5 秒才复苏新文明 |
| referenceMass / luminosityExponent | 10⁶ / 3.5 |
| distanceFloor / referenceFlux / equilibriumTemperature | 0.02 / 1 / 278 K |
| maximumEvents | 最多保留最近 40 条；左下详细观测显示最近 8 条 |

窗口 CV = 标准差 / 平均辐照，使用窗口实际样本的总体方差；均值为 0 时 CV=0，但 F=0 仍是极端过冷，不会变成宜居。指标展示当前 F，而 CV 来自历史窗口，进入和留存需要窗口就绪。

### 状态与事件流程

1. reset 后“观测中”、第 1 号文明存活、年龄 0。无危险但历史不足时继续观测，不伪造样本；历史就绪且温和稳定连续 0.25 秒才进入恒纪元，否则转乱纪元。非恒纪元状态遇到极端危险立即显示乱纪元，但文明死亡仍须独立确认 0.25 秒。
2. 已有恒纪元使用较宽的 F / CV 留存带；短时坏状态只显示候选原因，连续 0.10 秒才转乱，恢复留存即清候选。若历史失效，则不继续声称稳定：根据危险退为乱纪元或观测中。
3. 危险连续 0.25 秒记录灭绝、原因与年份；离开危险立即清除危险候选。死亡时的年龄冻结，并不在死后继续累加。
4. 死亡文明须在**已有恒纪元**且满足严格 habitable 条件（就绪、F∈[0.6,1.8]、CV≤0.18、无近星风险）连续 0.5 秒，才文明号加一、重建出生时间与年龄并记录复苏；只回到宽留存带不能复苏。
5. 纪元变更、灭绝、复苏分别记录 simulationTime、year、type、原因等数据。snapshot 返回深拷贝，外部不能通过修改快照破坏内部状态。演示年只影响显示比例，不改变模拟秒阈值。

重复时间戳幂等；时间倒退重置历史与文明。迟到调用只记录一个当前真实样本，不补造过去数据；间隔 >1.2 秒清持续候选，不把未知空档当成连续宜居或危险。非有限时间忽略；角色映射无效或坐标 / 质量非有限时，指标无效、清窗口 / 候选并回到观测中，不伪报恒纪元。状态依赖积分时间，所以精度升到 128× 不加速文明。

以上刻意声明为**游戏化环境规则**：278 K 只是 F=1 下的示意温度，脚本坐标未标定真实天文距离；不含气候反馈、自转、大气或完整恒星光谱。不是精确气候预报，也不是真实天文学的“恒纪元 / 乱纪元”定义。

## 共享与诊断接口

原共享字段在 `window.threeBodyApp.simulation.shared` 中保留：

| 字段 | 含义 |
| --- | --- |
| `zxx, zxy, zxz` | 整逻辑帧初质心；初始化 / 重置 / 质量改动时即时更新 |
| `xx1…xx4, yy1…yy4, zz1…zz4` | 相对于该质心、按 rxz 旋转后的前四体坐标；天体数变化时由 `refreshStructure` 增删并清理多余键 |
| `tx, ty, gjz` | 视差输入与负镜头距离，默认 0、0、-9；非有限输入分别回退为 0、0、-9。`gjz` 只读，镜头距离由自动取景独占 |
| `rxz, gj` | 视差开关、轨迹开关（gj 为 0 / 1） |
| `cfw` | 0 / 1 越界标志；没有隐含自动重置 |
| `rst` | 写入 1 可由下次 stepFrame 调用先行处理重置，处理后归零；即使 fault 存在或调用步长为 0 也可消费 |

页面可通过数字查询参数 `?seed=12345` 选择确定性随机序列，便于复现；默认仍使用 Math.random。诊断 API 在 v3 的基础上新增：`selectBody(index)`、`bodyList`、`addStar(spec)`、`addStars(spec, count)`、`removeStar(index)`、`setRelativity(bool)`、`setLightSpeed(c)`、`godHand`（pick / beginDrag / moveDrag / endDrag / isDragging / dragVelocity / isPending / lastRelease / history）与 `compatibility`（`{ missing, native, warned, warnOnce }`，记录物理模块缺失的成员）。已有 `setPrecision`、`setPaused`、`resetSimulation`、`restoreDefaults`、`setPreset`、`startSimulation`、`returnToStartup`、`setPanel`、`setWallpaper`、`applyInitialPositions(mode)`、`advanceFrames(count)` 和 `snapshot()` 继续可用；可读取 simulation、view、settings、renderer、epochTracker 及 positionDraft。其中 advanceFrames 是显式测试入口，会主动推进指定逻辑帧，即使 UI 处于暂停也不会把它当成用户等待时间；实际 RAF 运行仍遵守上述暂停规则。

## 构建、验证与证据

构建按 physics → epochs → renderer → app 顺序内联，主交付仍是上一层 [三体模拟.html](<../三体模拟.html>)，加入 v4 模块不破坏离线 classic script 运行方式（构建只做字符串替换，源码改一个字节产物字节数就变）。

构建 / 数值测试可用 Node.js 20+；浏览器 QA 使用 Node.js 22+ 的原生 WebSocket / fetch，并需要已安装的 Chrome 或 Edge。在项目目录**逐个文件**执行（不要用 `node --test`：沙箱会拒绝为子进程创建管道，报 EPERM）：

```powershell
node tools/build.mjs
node tests/physics.test.cjs
node tests/dynamics.test.cjs
node tests/epochs.test.cjs
node tests/initial-state.test.cjs
node tests/nbody.test.cjs
node tests/relativity.test.cjs
node tests/collisions.test.cjs
node tests/verify-relativity.cjs
node tests/ui-contract-probe.cjs
node tests/pointer-path.test.cjs
node tests/browser.test.mjs   # 真机浏览器 QA，需解除沙箱后再运行
```

### 数值回归：195 项全绿

| 套件 | 项数 | 结果 | 覆盖 |
| --- | --- | --- | --- |
| [physics.test.cjs](<tests/physics.test.cjs>) | 26 | 26 pass / 0 fail | 原公式、软化跳变、约束、零质量、轨迹、旋转、步长、原脚本 VM 对照 |
| [dynamics.test.cjs](<tests/dynamics.test.cjs>) | 13 | 13 pass / 0 fail | 统一倍率、观测初态、真实积分、source 兼容 |
| [epochs.test.cjs](<tests/epochs.test.cjs>) | 42 | 42 pass / 0 fail | 阈值边界、滞回、危险延迟、复苏、无效 / 倒退历史，以及 `destroy` 后纪元 / 文明冻结与重置恢复 |
| [initial-state.test.cjs](<tests/initial-state.test.cjs>) | 80 | 80 pass / 0 fail | 原子拒绝、稀疏 / 非有限输入、深拷贝、随机间距与退化 RNG、三维初速、零质量 |
| [nbody.test.cjs](<tests/nbody.test.cjs>) | 20 | 20 pass / 0 fail | 增删天体、逐天体编辑、hold / release、恢复默认四体、环带共面圆轨道 |
| [relativity.test.cjs](<tests/relativity.test.cjs>) | 6 | 6 pass / 0 fail | 1PN 开关与属性契约、c 范围、v/c 读数、数值稳定 |
| [collisions.test.cjs](<tests/collisions.test.cjs>) | 8 | 8 pass / 0 fail | 完全非弹性并合、动量守恒、黑洞坍缩阈值、无质量 / `collisions:false` 旁路、恒星吞并行星的两种索引顺序 |

合计 **26 + 13 + 42 + 80 + 20 + 6 + 8 = 195** 项。归档输出见 [physics](<test-results/physics-test-output.txt>)、[dynamics](<test-results/dynamics-test-output.txt>)、[epochs](<test-results/epochs-test-output.txt>)、[initial-state](<test-results/initial-state-test-output.txt>) 与 [relativity](<test-results/relativity-test-output.txt>)；`test-results/nbody-test-output.txt` 是加入第 20 项之前生成的旧归档（当时 19 项）。

### 非浏览器行为验证：界面契约 24/24、指针链路 20/20

| 套件 | 项数 | 结果 | 覆盖 |
| --- | --- | --- | --- |
| [ui-contract-probe.cjs](<tests/ui-contract-probe.cjs>) | 24 | 24 pass / 0 fail | 参数绑定与 DOM id、导出表面（44 个成员覆盖 4 个浏览器套件调用的全部成员）、相对论卡片诚实文案、`manualPoints` 排布（表单三元组 / 程序化三元组 / 环带模板 / 错开 0.6 与 ±20 钳制） |
| [pointer-path.test.cjs](<tests/pointer-path.test.cjs>) | 20 | 20 pass / 0 fail | 6 px 拖动阈值与 hold / release、两遍质心补偿收敛（指针停住后残差 0.161 px）、抛出速度 = Δ世界坐标 ÷ 模拟秒数并逐分量夹到 `min(20, 0.9c)`、甩停归零、±20 位置夹取但采样保留指针意图、`pointerleave` / `pointercancel` / `clearDragState` 清理、空白处按下不进入拖动 |

第二个套件把 [app.js](<app.js>) 的画布指针监听器、`godDrag` 状态机与 `godHand` QA 表面**按源码文本抽取**（花括号配对；`VELOCITY_WINDOW_MS` / `SAMPLE_LIMIT` / `RELEASE_SPEED_LIMIT` 等常量也从原文抽取，不手抄），在 stub DOM / sim / renderer 上以 `new Function("deps", "with (deps) {...}")` 执行真实事件序列。它验证**接线与状态机**，不渲染像素、不经过真实浏览器事件队列，因此**不能替代真机 QA**；真机结论见下节。

### 独立相对论验证：11/11 PASS

[verify-relativity.cjs](<tests/verify-relativity.cjs>) 不读实现，只通过冻结的公开 API 构造场景：中心天体质量 1e6、无质量测试粒子、`a = 1`、`e = 0.5`、近星点 `rp = 0.5`、`vp = sqrt(GM(1+e)/(a(1-e)))`，解析期望 `predicted(c) = 6πGM/(a(1-e²)c²)`。进动在**连续近星点通过处**用 Laplace–Runge–Lenz 矢量方向的最小二乘斜率测量：扰动轨道上 osculating LRL 每个轨道内按 `O(v²/c²)` 振荡，固定时间采样会把任意振荡相位混进答案，而近星点处 LRL 沿拱线、稳定到约 1e-4。

| 检查 | 结果 |
| --- | --- |
| 牛顿对照无拱线进动（阈值 `|slope| < 2e-3`） | 1.041e-13 rad/orbit |
| 1PN 进动为顺行（非逆行） | 通过 |
| c = 0.3 与解析式相对误差 < 5% | 实测 1.8531e-2 vs 解析 1.8638e-2（**−0.57%**） |
| c = 0.6 与解析式相对误差 < 3% | 实测 4.6530e-3 vs 解析 4.6600e-3（**−0.14%**） |
| 近星点 LRL 模长与 `GM·e` 偏差 < 5% | **0.001%** |
| 进动按 `1/c²` 缩放（与 4 的偏差 < 10%） | 比值 **3.9827** |
| 与独立 RK4 对照（相对差 < 1e-3） | **4.01e-4%**（1.8531261e-2 vs 1.8531336e-2） |
| c 增大时收敛到牛顿（c = 1.0 的偏差 < c = 0.1 的 5%） | 通过 |
| 无相对论时动量漂移 < 1e-12 | 1.85e-15（对照） |
| 开 1PN（c = 0.1，600 帧，三体）动量漂移 < 1e-12 | **1.19e-15** |
| naive 角动量漂移 < 5e-2 | **1.911e-3**（对照 2.05e-15） |

第 7 项是最强检查：脚本用纯 RK4 直接积分**冻结的逐对公式** `a = -(mu/r³)·d·(1+A) + (4·mu/(c²·r³))·(d·V)·V`（其中 `A = (V² - 4·mu/r)/c²`），与仿真实现的进动独立对照，两者在 1e-6 rad/orbit 量级一致。

### 单文件产物核验（本轮构建）

- 工作区根目录的 `三体模拟.html` = **256060 字节**（mtime 2026-11-11 09:25），sha256 前 16 位 `67C87FCA8BD15D85`。
- **这个数字是移动靶**：源码改一个字节产物就变，构建只做字符串替换。任何字节数 / 哈希都只代表测量当刻，请以自己重建后的实测为准（`node tools/build.mjs` 会打印字节数）。
- 内联 **4 段 script + 1 段 style**（physics → epochs → renderer → app → styles）；`tools/check-bundle.mjs` 复核每段 `parses:true identical:true`：physics 45792、epochs 20626、renderer 28415、app **89980**、styles.css 34633 字节（脚本段比源文件多 4 字节，那是构建包裹的换行）。4 段脚本均通过 Node 语法检查（`vm.Script` 编译，等价于 `node --check` 的语法校验）。
- 外部请求扫描：整份单文件只有两处 http(s) 字符串——页脚那个**需要用户点击**的 B 站原视频链接，以及 favicon data URI 里的 SVG 命名空间 `http://www.w3.org/2000/svg`；没有任何 `src` / `href` 指向外部资源或本地文件。

### 真机浏览器 QA：58/58 PASS

[browser.test.mjs](<tests/browser.test.mjs>) 是零依赖的 Chromium DevTools Protocol 套件，**共 58 项检查**（`await check(` 静态计数，全部为顶层调用，无嵌套跳过），覆盖启动页、19 项参数控件、精度 16× / 128× 时标、轨迹、DD 只告警、纪元文明与行星吞噬后的“文明已毁灭”、壁纸、说明弹窗、全屏、自动取景、三维初态（桌面 / 手机）、四组控制台结构与左下详细观测、三维起始位置位于 01 内、精度 / 相对论无卡片边框与 11px / #a9c3ba 统一字体、03 内无重复“画面设置”、时间倍率 label 仅 sr-only、天体列表与行内编辑器（质量 / 位置 / 视觉大小，编辑器位于选中 `.body-item` 内）、名称编辑与空白回退、编辑 / 收起按钮合并、? 说明的悬停 / 点击 / Esc / 不误触展开、大按钮两个页签与随机生成、折叠式添加表单、手机大按钮适配、天体添加 / 删除 / 恢复默认四体、相对论开关与对数 c 滑条、v/c 读数与警告、选中 / 高亮环 / 列表同步、真实鼠标点击选中与空白取消、真实拖拽移动天体并带速抛出（不旋转镜头）、右键只旋转镜头、Esc / Delete、渲染统计与拾取，以及离线单文件的零请求 / 零异常断言。

本轮在 Edge `--headless=new`（1440×960 桌面 + 手机模拟）实测：**58/58 PASS**，输出 `Real-browser validation passed: 58 checks`，[browser-report.json](<test-results/browser-report.json>) 记 `completed:true`、58 项全部 `passed`、`exceptions:[]`。该历史套件的吞噬用例在 `advanceFrames` 后等待一次真实 rAF；现版改为每逻辑步立即消费碰撞事件，`advanceFrames` 也会同步更新文明与特效，`frame()` 仅作事件兜底。

另外三套真机脚本同样全绿：[halo-center.test.mjs](<tests/halo-center.test.mjs>) **14/14**（光晕半径 / 四芒星 / 悬停细环 + 引线 + 坐标 + 星名的渐隐标注，附 wallpaper / console / mobile 截图）、[verify-god-hand.mjs](<tests/verify-god-hand.mjs>) **11/11**（真实指针拖拽的质心补偿、逐帧跟踪误差 0.0 px、抛出速度与 1PN 上限）、[verify-v4-ui.mjs](<tests/verify-v4-ui.mjs>) **23/23**（旧 v4 界面契约）。

headless 抖动带来的偶发失败已从测试侧消除，不改产品行为：时钟检查按「每逻辑帧固定 0.2/60 s」的硬契约断言，墙钟一致性放宽为健全性区间；拖拽 held 检查关闭 `collisions`，避免随机化后的恒星恰好被拖到另一颗星身上触发并合（并合路径由 collisions.test.cjs 与浏览器「restores the default four」用例覆盖）。单文件 UI 用例在注入 90k 质量恒星后只做一次立即渲染，不再推进 30 帧：随机恒星质量叠加 1PN 近距引力弹射可能把行星甩出画面，这属于物理结果而不是 UI 回归；可见性由受控的 renderer stats / drafting 用例覆盖。

## 已知的文档与代码差异（含本轮已修复项）

1. **已修复**：[index.html](<index.html>) 说明弹窗“上帝之手”段落原写“暂停时为零，因此暂停拖动只改变位置”，与 [app.js](<app.js>) 的 `dragSpeedMultiplier()`（`clamp(settings.speed, 0.01, 1000)`，与暂停状态无关）不符；现已改为“暂停时按时间倍率（钳制在 0.01～1000）折算而不是取零，所以暂停状态下拖动同样会保留速度”。README 与代码一致。
2. **已修复**：[index.html](<index.html>) 相对论卡片原先写“严格守恒总动量与角动量”，现已改为“逐对反对称的构造使牛顿总动量保持到机器精度（实测 1.2×10⁻¹⁵）；牛顿角动量不是严格守恒量（相对漂移约 1.9×10⁻⁵/c²；严格守恒的是含 1PN 修正的正则量，本实现未单独输出）”。README 与本文件的表述与之一致：naive 角动量 / 能量带 `O(1/c²)` 修正（实测漂移 1.911e-3，无相对论对照 2.05e-15），真正的 1PN 方程里守恒的是正则动量，本项目测得的 1.19e-15 只是逐对反对称构造的性质，不能当作 EIH 保真度证明。
3. **已修复**：[index.html](<index.html>) 说明弹窗开头原写“保留四个天体、固定初始位置”，现已改为“默认保留四个天体的固定初始位置与随机初速度、原引力软化、第四天体约束、质心参考系与渐隐轨迹，并在此基础上新增天体管理（增删与逐天体编辑）、上帝之手拖动与弱场保守 1PN 相对论修正”。
4. 已在 v4 修正的实现问题（供对照）：环带预设曾把 XZ 环位置配 XY 平面速度，`v` 与 `r` 不垂直；现已统一为 XZ 平面并有 nbody 回归覆盖。`test-results/nbody-test-output.txt` 是修复 / 新增测试之前的旧归档。
5. **真机首跑抓到并已修复的真实缺陷**：界面“手动坐标”加星在真实浏览器里必然抛 `Body property must be finite: x`（栈：`physics.js:154` 的 `bodyNumber` → `normalizeBodyPatch` → `addBody` → `app.js` 的 `addBodySpecs` → `addStar`）。根因是 `bodySpecs` 把表单发来的**单个 `[x,y,z]` 三元组**当成点数组，`positions[i]` 退化成裸数字，`options.x` 变成 `undefined`（环带 / 随机两种放置不经过这条路径，所以早先只查表单的检查没发现）。修复：新增 `manualPoints(coordinates, count)`——接受单个三元组或三元组数组，每轴 `clamp(Number(v) || 0, -20, 20)`；超出给定三元组的天体绕**最后一组**坐标在 XZ 平面按半径 `0.6` 均匀错开（`y` 不变，角度 `i/count × 2π`）；环带模板不再被误当手动模式。`ui-contract-probe.cjs` 第 24 项覆盖排布，`pointer-path.test.cjs` 覆盖端口接线。这条缺陷是当时 52 项真机套件在无法启动浏览器之外**唯一**留下的实质收获：它在 `tests/browser.test.mjs:357` 处中止前先跑到了 `addStar`。

## 出处

原作者 **--Sykm--**，公开简介署名 **sykm**。已核对 [视频公开简介 / API](<https://api.bilibili.com/x/web-interface/view?bvid=BV1gDg9z5EKP>)，其中 RK4、引力牢笼及斥力防撞的文字描述与本次提供源码不完全一致，移植取实际源码为准。[公开视频](<https://www.bilibili.com/video/BV1gDg9z5EKP/>) 封面已取得，但未播放；未进行逐帧或逐像素动态一致性验证。完整原场景、模型和材质缺失，因此程序化重绘是明确的替代，不是对原资产的完整复刻。天体管理、上帝之手与 1PN 相对论选项均为本移植版新增，不在原源码中。
