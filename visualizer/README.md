# SpectraLoom：3D 粒子音乐可视化（Kiroween 幽灵版）

> Every song becomes a haunting — watch its ghost dance.

纯静态页面，Three.js 通过 importmap 从 CDN 引入，没有 npm 依赖。它不引用、也不修改 `src/musicfeel/` 里的任何代码。

## 运行

```bash
# 在项目根目录启动（这样页面也能读取 output/ 下的 events.json）
python3 -m http.server 8000
# 浏览器打开
open http://localhost:8000/visualizer/
```

1. 点开场的「Enter the haunting」或底部的「Summon a song」，选择本地 mp3 或 wav，选好后自动播放。
2. 可选：点「Séance script (events.json)」选择 `output/<song_id>/events.json`。不选就进入纯实时音频模式。
3. 也可以用 `http://localhost:8000/visualizer/?events=<song_id>` 自动读取 `output/<song_id>/events.json`，然后只需要再选音频。

快捷键：`H` 隐藏或显示全部界面（录屏用），`空格` 播放或暂停。

首次加载需要联网下载 three@0.164.1 和 Creepster 字体（优先 npmmirror 镜像，其次 jsDelivr 和 Google Fonts）。`index.html` 里的启动脚本会依次尝试 npmmirror、jsDelivr、unpkg，用第一个能下载成功的生成 importmap。引擎加载完成之前选择的文件会先存起来，加载完成后自动处理；加载失败会在页面顶部提示。

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `index.html` | 启动器、标题（Creepster 字体）、开场遮罩、深色玻璃控制条 |
| `js/main.js` | 入口：把各模块串起来，跑每帧主循环 |
| `js/audio.js` | 播放音频，用 AnalyserNode 读取频谱（对数频段、自动增益、帧间平滑），检测实时低频鼓点 |
| `js/director.js` | 读取 events.json：曲线线性插值，越过的鼓点和高光，段落，歌词，高光蓄力 |
| `js/rings.js` | 招魂圈：170 环 × 220 点的 Ring Buffer，在环面内向外扩散 |
| `js/planet.js` | 魂球：惨白粒子球面、实心惨白球体、外发光 |
| `js/ghosts.js` | 12 只 Canvas 绘制的幽灵 sprite，上飘、晃动、随节拍放大变亮 |
| `js/shards.js` | 中层：InstancedMesh 几何碎片（方块、三角、圆片）径向爆发 |
| `js/stardust.js` | 背景层：游荡的魂火 |
| `js/camera.js` | 相机状态机：远景 / 环绕 / 掠环 / 俯瞰，切换时沿球面平滑插值 |
| `js/ui.js` | 控制条、段落名、歌词、H 键隐藏 |

## 画面构成（幽灵主题）

配色：背景是墨绿黑 `#050807`，FogExp2 雾色跟随背景，浓度 0.028。粒子用幽灵三色：惨白 `#EAF6F0`、幽绿 `#7CFFB2`、冷紫 `#A78BFA`。valence 只在每层主色上叠最多 15% 的冷紫（低）或惨白（高）。

- 魂球（`planet.js`）：1.4 万个惨白微粒铺成球面，按频谱轻轻起伏。里面是一颗带柔和明暗的惨白实心球，外面有一层幽绿 + 惨白的外发光，随频谱能量呼吸。
- 招魂圈（`rings.js`）：170 帧的 Ring Buffer，每帧在魂球赤道外侧生成一个 220 点的频谱圆环，向外扩散成幽绿细光环。形状逻辑和之前一样，这次只改了颜色和透明度。
- 幽灵（`ghosts.js`）：12 只用 Canvas 画的幽灵（圆头、波浪下摆、黑眼睛），半透明，绕魂球缓慢上飘、左右晃。鼓点和高光时放大变亮，由 `main.js` 现有的 `onBeat` / `onHighlight` 调用，没有新的时间线逻辑。
- 几何碎片（`shards.js`）：冷紫色，鼓点和高光时从最内圈招魂圈向外炸出。
- 魂火（`stardust.js`）：幽绿 / 冷紫 / 惨白的小光点在雾里慢慢飘、忽明忽暗。

开场有一层遮罩：点「Enter the haunting」会打开选歌窗口，选好后自动播放；也可以点「or watch the fog in silence」直接进入。

## events.json 字段如何驱动画面

| 字段 | 效果 |
| --- | --- |
| `beats` | 魂球和招魂圈内缘脉冲扩张，炸出几何碎片，幽灵放大变亮 |
| `curves.loudness` | 星球半径和星环内缘半径的包络（线性插值，再做时间平滑） |
| `curves.arousal` | 星环向外扩散的速度、旋臂扭转程度、浪峰高度、碎片数量 |
| `curves.valence` | 最多 15% 的冷（冰蓝）或暖（香槟白）色调 |
| `sections` | intro/outro 用 3/4 俯侧远景；verse 用中景环绕；chorus 每 16 拍先贴着环面低角度掠过 10 拍，再切到星球正上方俯瞰 6 拍；bridge 用俯瞰 |
| `highlights` | 在 `time - lead_sec` 到 `time` 之间星球和星环收缩、扩散放慢（蓄力），到 `time` 时猛地扩张，星环炸散，大量碎片飞出，FOV 冲击 |
| `lyrics` | 底部显示当前歌词，`key` 为 true 的行加粗 |

没有加载 events.json 时：鼓点来自实时低频检测，半径来自实时响度，机位按能量相对水平自动切换（带迟滞，每个机位至少停 6 秒）。

如果音频时长和 events.json 的 `duration` 相差超过 3 秒，页面会提示两者可能不是同一首歌。
