# Bugfix Requirements Document

## Introduction

这一轮只修节拍分析的时间尺度错误。用户测试可视化（`visualizer/`）时发现鼓点、重音和画面对不上。查下来是 `analyze_rhythm` 把 16 kHz 的采样交给按 44.1 kHz 工作的 essentia 节拍算法，拍点时间整体被压缩到约 0.36 倍，BPM 也不可信。交接记录见 `docs/handoff/beat-timing-fix.md`。

用户决定先修这个问题，再做 `song-brief-round3-fix` 的 tasks。

### 现象

两首验收歌 events.json 里的 `beats` 都在 70 秒左右就结束了：

| 歌曲 | 输出目录 | 时长 | 第一拍 | 最后一拍 | 拍数 | 最后一拍 / 时长 | 文件里的 BPM | 拍间隔中位数 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Black Sorrow（박병훈） | `output/471148fcf05e17ff/` | 193.549 秒 | 0.615 秒 | 69.846 秒 | 114 | 0.361 | 99.3 | 0.604 秒 |
| Lay Down（Caravan Palace） | `output/9a294ef65534dc0c/` | 188.932 秒 | 0.488 秒 | 68.011 秒 | 146 | 0.360 | 129.2 | 0.464 秒 |

- 「最后一拍 / 时长」都约 0.36，正好是 16000 / 44100 ≈ 0.3628。
- 拍间隔中位数换算成 BPM 是 99.3 和 129.3，和文件里的 BPM 吻合。说明 essentia 输出的 BPM 和拍点在它自己认为的时间尺度上是一致的，整个时间尺度错了。

复现（只读 JSON，负载很低）：

```
python3 -c "import json;e=json.load(open('output/471148fcf05e17ff/events.json'));b=e['beats'];print(len(b),b[-1],e['duration'],e['bpm'])"
```

### 根因核实

- `src/musicfeel/stages/audio_loader.py`：`load_audio(path, target_sr=16000)` 把音频解码并重采样到 16 kHz。流水线 `load()` 的缓存参数是 `{"target_sr": 16000}`。
- `src/musicfeel/stages/rhythm_analyzer.py`：`analyze_rhythm(audio)` 把 `audio.samples` 直接交给 `essentia.standard.RhythmExtractor2013(method="multifeature")`，没有用到 `audio.sr`，也没有重采样。
- essentia 文档写明 RhythmExtractor2013 要求输入是 44100 Hz（[RhythmExtractor2013 文档](https://essentia.upf.edu/reference/std_RhythmExtractor2013.html)）。它把 16 kHz 的采样当成 44.1 kHz，认为整首歌只有约 0.36 倍长。
- 不能把拍点时间乘以 44100 / 16000 了事：essentia 内部的速度范围（40–208 BPM）和起音检测参数都按 44.1 kHz 设定。真实歌曲在它眼里快了约 2.76 倍，它挑出的速度可能是某个倍数关系上的错误值，换算回来也不可信。
- 情绪、响度和亮度特征、分段都用 `audio.sr` 换算时间，没有这个问题。

### 受影响的地方

| 使用方 | 位置 | 影响 |
| --- | --- | --- |
| 可视化鼓点 | `visualizer/js/director.js` 读 `beats`，`main.js` 的 `onBeat` | 前 70 秒拍点位置不对，70 秒后没有拍点 |
| 高光候选「节拍密度明显变化」 | `highlight_detector._density_changes`（4 秒窗口比较拍数） | 两首歌都在 72.0 秒出了一个强度 1.00 的假候选：68–72 秒还有几拍，72–76 秒 0 拍 |
| Song_Brief 标题行 BPM | `brief_writer.render_brief`（`BPM {int(round(data.bpm))}`） | 数值不可信 |
| events.json 的 `bpm`、`beats` | `pipeline.events_file` → `events_writer` | 同上，可视化读的就是它 |

`grep` 核对过：读 `rhythm()` 结果的只有 `highlights()`（用 `beats`）、brief（用 `bpm`）和 events（用 `bpm`、`beats`）。segmenter、feature_summarizer、description_generator 不读拍点。

### 缓存问题（修算法时一起要处理）

- `pipeline.rhythm()` 调用 `self._cached("rhythm", {}, compute)`，参数是空的。只改算法不改参数，会继续读到旧的错误拍点。
- `pipeline.highlights()` 的缓存参数只有 emotion、features、sections、lyrics 和 `"algo": 3`，没有 rhythm，`detect_candidates` 却用了 `rh.beats`。拍点变了，高光缓存不会失效。下游的 summarize、describe 按高光内容做缓存键，高光变了会自动跟着变。

### 测试为什么没发现

- `tests/integration/test_end_to_end.py::test_real_essentia_load_and_rhythm` 用 16 kHz、20 秒、120 BPM 的点击音轨走 `load_audio` → `analyze_rhythm`，正好经过出错的路径，但只断言 `res.bpm is None or 60 <= res.bpm <= 200`，没有检查拍点时间。
- 它带 `integration` 标记，默认不跑（测试基线里的「1 deselected」）。
- 其他测试注入的是假 rhythm（固定 120 BPM、0.5 秒间隔），不经过 essentia。

### 范围

- 改 `analyze_rhythm` 的采样率处理，让拍点和 BPM 用真实秒数。具体做法（在分析前把 16 kHz 重采样到 44.1 kHz，或给节拍分析单独按 44.1 kHz 解码一次）在 design 阶段决定。
- 改 `pipeline.rhythm()` 和 `pipeline.highlights()` 的缓存参数，让旧的拍点和高光缓存失效。
- 收紧 essentia 节拍测试的断言。
- 不改 `visualizer/` 的代码。可视化读 events.json，上游修好后它自然对齐。
- 不改 `_density_changes` 和其他高光规则的算法。如果 design 阶段发现拍点修正后还必须改这些规则，先停下来和用户确认。
- 不改 `song-brief-round3-fix`、`song-brief-round2-followup-fix` 和其他已有 spec 的文件。round3 里依赖 72.0 秒候选的验证样本，等本 spec 修好、两首歌重跑后再回去更新。
- 修复前的测试基线在开始实现前确认。按用户的负载要求，完整测试套件、`tests/integration/test_end_to_end.py` 和真实歌曲运行都要先征得用户同意。

### 看到但不在本轮范围的现象

只记录，不修。

- 可视化在浏览器端还有一条实时起音检测（`main.js` 的 `liveOnset`），和 events.json 的 `beats` 是两条路。本轮不改它；复测时要分开看，不能把它的表现算作本轮修复的结果。
- 真实歌曲的正确 BPM 目前不知道。本 spec 不写死任何一首歌的 BPM 数值。

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN `analyze_rhythm` 收到 16 kHz 的音频 THEN 系统把采样直接交给要求 44.1 kHz 的 `RhythmExtractor2013`，输出的拍点时间被压缩到约 0.36 倍。例如 Black Sorrow 时长 193.5 秒，最后一拍 69.8 秒；Lay Down 时长 188.9 秒，最后一拍 68.0 秒；两首歌约 70 秒以后都没有拍点

1.2 WHEN 同样的情况 THEN 系统输出的 BPM 建立在错误的时间尺度上，写进 events.json 的 `bpm` 和 Song_Brief 标题行（Black Sorrow 99、Lay Down 129），数值不可信

1.3 WHEN 拍点在约 70 秒处中断 THEN `_density_changes` 在 72.0 秒报出强度 1.00 的「节拍密度明显变化」候选（68–72 秒有拍、72–76 秒 0 拍），两首歌都有，它们不是真实的节拍变化

1.4 WHEN 节拍算法改了 THEN `rhythm` 缓存的参数是空的，系统仍读到旧的错误拍点；`highlights` 缓存的参数不含 rhythm，拍点变了高光也不重算

1.5 WHEN 跑 `test_real_essentia_load_and_rhythm`（20 秒、120 BPM 的点击音轨）THEN 测试只检查 BPM 是否在 60–200 之间，不检查拍点时间和拍间隔，时间尺度错误能通过测试

1.6 WHEN 用户在可视化里播放歌曲 THEN 鼓点脉冲按错误的 `beats` 触发，前 70 秒和听到的鼓点对不上，70 秒之后没有鼓点脉冲

### Expected Behavior (Correct)

2.1 WHEN `analyze_rhythm` 收到任意采样率的 `LoadedAudio` THEN 系统 SHALL 按 essentia 要求的 44.1 kHz 做节拍分析，输出的拍点时间和 BPM SHALL 是真实秒数下的值。合成样本：16 kHz、20 秒、120 BPM 的点击音轨经过 `load_audio` → `analyze_rhythm` 后，BPM SHALL 在 120 ± 3 以内（实现时实测：essentia 对这段点击音轨直接按 44.1 kHz 分析也只报 118.7，经 16 kHz 重采样报 117.7；用户在实现阶段同意由 ± 2 放宽到 ± 3），最后一拍离 20 秒 SHALL 不超过 1 秒，拍间隔中位数 SHALL 在 0.5 ± 0.02 秒以内

2.2 WHEN 用修复后的代码重跑两首真实歌曲 THEN 拍点 SHALL 覆盖全曲：最后一拍离时长不超过 5 秒（结尾有静音或无节拍的尾奏时，要能用响度曲线解释）；拍数 − 1 和（最后一拍 − 第一拍）× BPM / 60 相差不超过 10%。具体 BPM 数值不写死

2.3 WHEN 拍点修正后重算高光 THEN 两首歌 72.0 秒的「节拍密度明显变化」候选 SHALL 消失；如果这个时间仍有密度变化候选，SHALL 能用修正后的真实拍点解释（前后 4 秒窗口的拍数确实相差很大）

2.4 WHEN 节拍算法改了 THEN `rhythm` 缓存的参数 SHALL 带上能区分新旧算法的内容（版本号或分析采样率），旧缓存不再被读到；`highlights` 缓存的参数 SHALL 包含 rhythm 结果的摘要或版本号，拍点变化时高光重算

2.5 WHEN 跑 essentia 节拍测试 THEN 测试 SHALL 断言 2.1 的三项（BPM、最后一拍、拍间隔中位数），时间尺度错误时测试失败

2.6 WHEN 用户在可视化里播放重跑后的两首歌 THEN 鼓点脉冲 SHALL 和听到的鼓点对齐，并持续到曲末附近。这一条由用户在浏览器里确认；agent 只能用 headless 方法检查 `beats` 被读到、`onBeat` 在 70 秒后仍被触发

### Unchanged Behavior (Regression Prevention)

3.1 WHEN 加载音频 THEN `load_audio` 的默认采样率 SHALL CONTINUE TO 是 16 kHz，`load` 缓存的参数 `{"target_sr": 16000}` 不变；情绪、特征、分段、歌词各阶段的缓存 SHALL CONTINUE TO 命中，结果和修复前相同

3.2 WHEN `postprocess_rhythm` 处理原始输出 THEN 系统 SHALL CONTINUE TO 丢掉 [0, 时长] 以外和非有限的拍点、排序去重、拍点保留 3 位小数、BPM 保留 1 位小数、confidence 截在 [0, 1]、没有拍点时报 `NO_BEATS`、BPM 不在 30–300 时报 `BPM_OUT_OF_RANGE` 并标为不可靠

3.3 WHEN `analyze_rhythm` 读不到采样或 essentia 出错 THEN 系统 SHALL CONTINUE TO 抛 `AudioError(path, "decode_failed")`，不返回部分结果；essentia 没装时 SHALL CONTINUE TO 抛 `ImportError`；essentia 仍是函数内延迟导入

3.4 WHEN 通过 `Deps.rhythm` 注入假的节拍函数 THEN 流水线 SHALL CONTINUE TO 使用注入的结果，不调用 essentia；用假 rhythm 的现有测试结果不变

3.5 WHEN 检测和选择高光 THEN 除了输入的拍点变了，`detect_candidates`、`_density_changes`、`select_highlights` 和主要变化分配的规则 SHALL CONTINUE TO 和修复前相同

3.6 WHEN 写出 events.json、song_brief.md、review_checklist.md THEN 系统 SHALL CONTINUE TO 使用原子写入；events.json 的字段不删、不改名、不改类型并通过 `validate_events`；Song_Brief 的格式不变，标题行仍显示 `BPM {整数}`

3.7 WHEN 使用现有 CLI 命令和参数（`run`、单阶段命令含 `rhythm`、`validate-model`、`confirm`、`--lrc`、`--force`）和现有 config.yaml THEN 系统 SHALL CONTINUE TO 按原有方式工作；如果新增配置项，SHALL 有默认值

3.8 WHEN 可视化运行 THEN `visualizer/` 的代码不变，浏览器端的实时起音检测（`liveOnset`）SHALL CONTINUE TO 按原样工作

3.9 WHEN 运行 `PYTHONPATH=src python -m pytest tests -q` THEN 已有的测试 SHALL CONTINUE TO 全部通过（`test_real_essentia_load_and_rhythm` 按 2.5 收紧后同样通过）；标为 xfail 的测试 SHALL 仍为 xfail 或转为通过，不出现新的失败
