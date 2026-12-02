# 节拍时间错位修复 Bugfix Design

## Overview

本轮只修节拍分析的时间尺度（bugfix.md 1.1–1.6）。修法分三块：

1. **节拍分析前重采样到 44.1 kHz**：`analyze_rhythm` 发现 `audio.sr` 不是 44100 时，先把采样重采样到 44100 Hz 再交给 essentia。加载阶段仍是 16 kHz，其他阶段不受影响（2.1、2.2）。
2. **缓存跟着失效**：`rhythm` 缓存参数从 `{}` 改为带版本号和分析采样率；`highlights` 缓存参数加上拍点的摘要，拍点变了高光就重算（2.4）。
3. **测试收紧**：新增不依赖 essentia 的单元测试，用假的 essentia 模块检查它收到的采样长度；把现有 essentia 集成测试的断言收紧到 BPM、最后一拍、拍间隔三项（2.1、2.5）。

72.0 秒的假候选（2.3）和可视化鼓点（2.6）不需要单独改代码，拍点对了它们就跟着对。

## Glossary

- **分析采样率（analysis sr）**：交给 essentia 的采样率，固定 44100 Hz（常量 `RHYTHM_SR`）。
- **加载采样率**：`load_audio` 解码后的采样率，默认 16000 Hz，情绪、特征、分段都用它。
- **essentia 秒**：essentia 按「采样数 / 44100」算出的时间。输入真的是 44.1 kHz 时等于真实秒数；输入是 16 kHz 时只有真实秒数的 0.3628 倍。
- **拍点摘要**：`_digest(rhythm.beats)`，拍点列表的 sha256。

## Bug Details

### Bug Condition

```
FUNCTION isBugCondition(X)
  INPUT: X = 交给 analyze_rhythm 的 LoadedAudio（samples、sr、duration）
  OUTPUT: boolean

  RETURN X.sr ≠ 44100        // essentia 把 X.samples 当成 44.1 kHz，时间尺度错 X.sr / 44100 倍
END FUNCTION
```

流水线默认 `load_audio(target_sr=16000)`，所以真实运行时这个条件总为真。下游的 1.2、1.3、1.6 都是它的后果；1.4（缓存）和 1.5（测试）是让修复生效、让错误能被发现的配套问题。

### Examples

| 输入 | 现在 | 修复后应得到 |
| --- | --- | --- |
| 16 kHz、20 秒、120 BPM 点击音轨 | essentia 看到约 7.3 秒的音频，拍点最晚约 7.3 秒，BPM 不定 | BPM 120 ± 3，最后一拍 ≥ 19 秒，拍间隔中位数 0.5 ± 0.02 秒 |
| Black Sorrow（193.549 秒） | 最后一拍 69.846 秒，114 拍，BPM 99.3 | 拍点覆盖全曲，最后一拍 ≥ 188.5 秒（结尾静音可解释的除外） |
| Lay Down（188.932 秒） | 最后一拍 68.011 秒，146 拍，BPM 129.2 | 同上，最后一拍 ≥ 183.9 秒 |
| 两首歌 72.0 秒 | 「节拍密度明显变化」，强度 1.00 | 消失，或能用真实拍点解释 |
| 44.1 kHz 的 `LoadedAudio`（假 loader） | 结果正确 | 采样原样交给 essentia，结果不变 |

## Expected Behavior

见 bugfix.md 2.1–2.6。

### Preservation Requirements

见 bugfix.md 3.1–3.9。重点：

- `load_audio` 默认 16 kHz、`load` 缓存参数 `{"target_sr": 16000}` 不变；emotion、features、lyrics、segment、review 的缓存参数不变，读缓存命中。
- `postprocess_rhythm` 一行不改。
- `Deps.rhythm` 注入的假节拍函数照常使用；用假 rhythm 的现有测试结果不变。
- 高光检测和选择的规则不改，只是输入的拍点变了。
- events.json 结构、Song_Brief 格式、CLI、`visualizer/` 都不变。

## Hypothesized Root Cause

根因已经在 bugfix.md「根因核实」里对照代码和 events.json 核实过，这里只列和修法对应的要点：

1. `analyze_rhythm` 不看 `audio.sr`，把 16 kHz 采样直接交给只认 44.1 kHz 的 `RhythmExtractor2013`（1.1、1.2）。这个算法没有 `sampleRate` 参数，只能在外面把输入变成 44.1 kHz。
2. `pipeline.rhythm()` 的缓存参数是 `{}`，算法改了也会命中旧缓存（1.4）。
3. `pipeline.highlights()` 的缓存参数不含拍点（1.4）。
4. 唯一走真实 essentia 的测试只检查 BPM 范围（1.5）。

## Correctness Properties

Property 1: Bug Condition - essentia 收到的是 44.1 kHz 采样

_For any_ 采样率 sr 和时长 d 的 `LoadedAudio`，`analyze_rhythm` 交给 `RhythmExtractor2013` 的采样数 SHALL 等于 `round(d × 44100)`（误差不超过 1 个采样）；用假 essentia 按「采样数 / 44100」生成的拍点，经 `analyze_rhythm` 输出后最后一拍 SHALL 落在 `[d − 拍间隔, d]` 内。

**Validates: Requirements 2.1, 2.2**

Property 2: Bug Condition - 真实 essentia 的时间尺度正确

用真实 essentia 分析 16 kHz、20 秒、120 BPM 的点击音轨：BPM SHALL 在 120 ± 3 以内（实测 117.7；直接 44.1 kHz 为 118.7，偏低主要来自 essentia 本身），最后一拍 SHALL ≥ 19 秒，拍间隔中位数 SHALL 在 0.5 ± 0.02 秒以内。

**Validates: Requirements 2.1, 2.5**

Property 3: Bug Condition - 缓存跟着节拍算法和拍点失效

`rhythm` 的缓存参数 SHALL 不等于修复前的 `{}`；_For any_ 两组拍点，`highlights` 的缓存参数 SHALL 在拍点相同时相同、拍点不同时不同；其余参数相同时，拍点以外的输入不影响这一项。

**Validates: Requirements 2.3, 2.4**

Property 4: Preservation - 44.1 kHz 输入和其他阶段不变

_For any_ sr = 44100 的 `LoadedAudio`，交给 essentia 的采样 SHALL 与 `audio.samples` 逐个相等（不重采样）。`postprocess_rhythm`、错误处理（`AudioError`、`ImportError`）、`Deps.rhythm` 注入、load / emotion / features / lyrics / segment / review / summarize 的缓存参数 SHALL 与修复前相同。

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9**

## Fix Implementation

### 设计阶段的决定

#### 决定 1：在 `analyze_rhythm` 里重采样（交接册的方向 A），不另外解码（2.1）

两种做法比较过：

| | A. 16 kHz 重采样到 44.1 kHz | B. 节拍分析单独按 44.1 kHz 解码 |
| --- | --- | --- |
| 改动 | 只改 `analyze_rhythm` | 要改 `pipeline.rhythm()`，让它拿到文件路径另外解码；假 loader 的测试也要跟着处理 |
| 运行负载 | 多一次重采样（soxr，几百毫秒级） | 多一次 mp3 解码，比 A 重 |
| 内存 | 一首 193 秒的歌，44.1 kHz float32 约 34 MB | 同样约 34 MB |
| 音质 | 只有 8 kHz 以下的频率（16 kHz 解码时已经丢掉了高频） | 全频带 |

本轮选 A：改动小、负载低，内存和 B 一样。风险是 8 kHz 以上的频率没了，主要靠镲片、踩镲撑节奏的段落可能少拍。点击音轨是宽频脉冲，测不出 A 和 B 的差别，所以这个风险要靠真实歌曲复测来看（见「真实歌曲复测」第 1 步）。

如果复测发现有明显的漏拍或 BPM 落到一半、两倍，再改成 B：`analyze_rhythm` 收到 44.1 kHz 时不重采样（Property 4），所以 B 只需要在 pipeline 里多解码一次再传进来，`analyze_rhythm` 不用再改。改 B 时要先和用户确认，`rhythm` 缓存的 `algo` 加 1。

不采用「拍点时间乘以 44100 / 16000」：原因见 bugfix.md「根因核实」。

#### 决定 2：用 librosa 的 soxr 重采样

- 用 `librosa.resample(samples, orig_sr=audio.sr, target_sr=RHYTHM_SR, res_type="soxr_hq")`。librosa 0.10.2 和 soxr 1.1.0 已经装在 `.venv` 里，`load_audio` 本来就用 librosa，不新增依赖。essentia 自带的 `Resample` 也能用，但 librosa 的行为和加载阶段一致，测试时也不需要 essentia。
- 结果转成连续的 float32 数组（`np.ascontiguousarray(..., dtype=np.float32)`），essentia 只接受 float32。
- librosa 在函数里延迟导入，和 essentia 一样。
- 重采样出错归到现有的 `except Exception`，抛 `AudioError(path, "decode_failed")`，不返回部分结果。
- `postprocess_rhythm` 的 `duration` 仍用 `audio.duration`，重采样不改变时长。

#### 决定 3：缓存参数

- `rhythm`：参数从 `{}` 改为 `{"algo": 2, "analysis_sr": RHYTHM_SR}`。`analysis_sr` 写明分析采样率，以后改成 B 时把 `algo` 加 1。
- `highlights`：参数加 `"beats": _digest(self.rhythm().beats)`。用拍点摘要，不用版本号：`--force rhythm` 重跑或以后再改节拍算法时，只要拍点变了高光就会重算，拍点没变就继续命中缓存。`"algo"` 保持 3，不和 round3 计划的「3 → 4」冲突。
  - 代价：`highlights` 读缓存前要先拿到 rhythm 结果。rhythm 有缓存时只是读一个 JSON；没缓存时本来也要算（高光的 compute 和 events 都要用它）。
- summarize、describe 的缓存键里已经有高光内容，高光变了会自动重算；这两项不用改。高光说明会重新调用 LLM，段落说明的提示词不变，继续读缓存。
- load、emotion、features、lyrics、segment、review 不改。
- 两首歌的 `highlight_status.json` 现在都是候选状态，没有人工确认。高光变了以后按现有规则重新保存为候选，不会丢掉任何确认。

#### 决定 4：可视化和 `_density_changes` 不改

- 可视化读 events.json 的 `beats`，拍点对了鼓点就对。`liveOnset` 是另一条路，不动。
- `_density_changes` 不改。72.0 秒的假候选来自拍点在 70 秒中断，拍点覆盖全曲后，它会消失或变成真实的密度变化。复测时用修复后的拍点重算一次候选来确认（2.3）。

### Changes Required

**`src/musicfeel/stages/rhythm_analyzer.py`**
- 新增常量 `RHYTHM_SR = 44100`。
- 新增纯函数 `to_analysis_rate(samples, sr) -> np.ndarray`：`sr == RHYTHM_SR` 时原样返回（转成连续 float32，不复制已经符合的数组）；否则用决定 2 的方法重采样。单独成函数，方便不装 essentia 时测试。
- `analyze_rhythm`：把 `samples` 换成 `to_analysis_rate(samples, audio.sr)` 再交给 essentia。其余（输入检查、延迟导入、错误处理、`postprocess_rhythm`）不变。
- 模块文档字符串写明 essentia 要求 44.1 kHz 输入。

**`src/musicfeel/pipeline.py`**
- `rhythm()`：缓存参数改为 `{"algo": 2, "analysis_sr": RHYTHM_SR}`（从 `rhythm_analyzer` 导入常量；这个模块顶层不导入 essentia，导入它不加重负载）。
- `highlights()`：参数加 `"beats": _digest(self.rhythm().beats)`。
- 不改：`load()`、`audio()`、其他阶段、`run_full`、CLI、events.json 组装。

**`tests/integration/test_end_to_end.py`**
- `test_real_essentia_load_and_rhythm`：断言改为 Property 2 的三项。只改这个测试的断言，不改文件里的其他测试。

不改：`audio_loader.py`、`highlight_detector.py`、`brief_writer.py`、`events_writer.py`、`models.py`、`visualizer/`、config.yaml，以及其他 spec 的文件。

## Testing Strategy

### Validation Approach

先在未修复的代码上跑缺陷探索测试，确认反例和根因一致；再修复；最后确认缺陷测试通过、保持不变测试仍通过。

**负载控制**（用户的长期要求）：每次只跑与当前任务相关的单个测试文件（`PYTHONPATH=src python -m pytest <文件> -q`），一次一个进程，不并行。新测试用假的 essentia 模块和几秒长的小数组，不读音频文件。完整测试套件、`tests/integration/test_end_to_end.py`（包括单独跑其中一个测试）和真实歌曲运行都要先征得用户同意。

### Exploratory Bug Condition Checking

新建 `tests/unit/test_beat_timing_units.py`，先只写缺陷探索部分，在未修复的代码上跑：

1. 假 essentia（1.1）：用 `monkeypatch.setitem(sys.modules, ...)` 放一个假的 `essentia` 和 `essentia.standard`（假 `essentia` 模块要带 `standard` 属性）。假的 `RhythmExtractor2013` 记下收到的采样数 n，按 0.5 秒间隔在 `[0, n / 44100)` 里生成拍点，BPM 固定 120。输入 16 kHz、4 秒的零数组。预期修复前：n = 64000，最后一拍约 1.0 秒，远小于 4 秒；修复后 n ≈ 176400，最后一拍约 3.5 秒。
2. 旧缓存（1.4）：在临时缓存目录里按修复前的参数 `{}` 写一条假的 rhythm 缓存（拍点只到 1 秒），再用假 essentia 跑 `rhythm` 阶段。预期修复前读到这条旧缓存。
3. 高光缓存（1.4）：用假依赖（照 `tests/unit/test_cli_examples.py` 的写法）跑 `highlights` 阶段，再换一组拍点、带 `force=["rhythm"]` 重跑，数 `detect_candidates` 被调用几次。预期修复前第二次没有重算。

把每条反例写进文件顶部注释，对照本文「Hypothesized Root Cause」；对不上就先停下来报告。

### Fix Checking

```
FOR ALL X WHERE isBugCondition(X) DO
  result ← analyze_rhythm_fixed(X)
  ASSERT Property 1 对 result 成立
END FOR
```

加上 Property 2（真实 essentia，需征得同意后单独跑）和 Property 3（缓存）。

### Preservation Checking

```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT analyze_rhythm_original(X) = analyze_rhythm_fixed(X)
END FOR
```

也就是 sr = 44100 时采样原样交给 essentia。另外检查：load、emotion、features、lyrics、segment、review、summarize 的缓存参数和修复前逐字相同；`Deps.rhythm` 注入时不调用 essentia；essentia 抛错时仍是 `AudioError(path, "decode_failed")`。

### Unit Tests

`tests/unit/test_beat_timing_units.py`（续上面的探索测试）：

- `to_analysis_rate`：16000 Hz、1 秒 → 长度 44100 ± 1、float32、连续；44100 Hz 输入原样返回；48000 Hz、1 秒 → 44100 ± 1。
- `analyze_rhythm` + 假 essentia：16 kHz 输入时最后一拍在 `[d − 0.5, d]` 内；44.1 kHz 输入时采样与输入逐个相等；假 essentia 抛错时得到 `AudioError`，`reason` 以 `decode_failed` 开头。
- 旧缓存不再命中、拍点变了高光重算（探索测试 2、3 在修复后转为通过）。
- 拍点不变时第二次跑 `highlights` 命中缓存，`detect_candidates` 不再调用。

### Property-Based Tests

新建 `tests/property/test_beat_timing_properties.py`（hypothesis，`max_examples=30`、`deadline=None`，文件头写明 `Feature: beat-timing-fix, Property N`）。只用假 essentia 和 3 秒以内的数组：

- Property 1：sr 取 {8000, 16000, 22050, 32000, 44100, 48000}，时长 0.5–3 秒，essentia 收到的采样数 = `round(d × 44100)` ± 1，最后一拍在 `[d − 0.5, d]` 内。
- Property 4：sr = 44100 时采样原样交给 essentia。

Property 2 只在集成测试里检查；Property 3 用上面的单元测试检查（要跑流水线，不适合多次随机）。

### 需要检查并按需修改的现有测试

- `tests/property/test_prop_03_rhythm_postprocess.py`：`postprocess_rhythm` 不改，预期不变。
- `tests/unit/test_cli_examples.py`：数 rhythm 被调用的次数（`base["rhythm"] == 1` 等）。`highlights()` 现在先读 rhythm，但 rhythm 有内存记忆和缓存，预期次数不变，运行确认。
- `tests/property/test_prop_32_pipeline_idempotent.py`、`tests/unit/test_cache_examples.py`、`tests/unit/test_smoke.py`：预期不变，运行确认。
- `tests/integration/test_end_to_end.py`：只改 `test_real_essentia_load_and_rhythm` 的断言。征得同意后单独跑这一个：`PYTHONPATH=src python -m pytest "tests/integration/test_end_to_end.py::test_real_essentia_load_and_rhythm" -m integration -q`（20 秒的合成音轨，负载小）。整个文件和完整套件另外问。

### 真实歌曲复测（重负载，每一步执行前都要征得用户同意，一首一首来）

1. **只跑节拍**（agent 可以跑，不需要 LLM）：`PYTHONPATH=src python -m musicfeel.cli rhythm "<mp3>" --title "<歌名>" --artist "<歌手>" --config config.yaml`。读 `cache/` 下新的 rhythm JSON，检查 2.2：最后一拍离时长不超过 5 秒；拍数 − 1 和（最后一拍 − 第一拍）× BPM / 60 相差不超过 10%。BPM 报给用户，请用户凭耳朵判断是不是明显快了一倍或慢了一半。不对的话先停下来，讨论是否改成方向 B。
2. **重算密度候选**（只读 JSON，负载很低）：用新拍点调用 `_density_changes`，看 72.0 秒的候选是否消失（2.3）。
3. **完整重跑**（用户在自己的终端跑，需要 `LLM_API_KEY`）：`PYTHONPATH=src python -m musicfeel.cli run "<mp3>" --title "<歌名>" --artist "<歌手>" --config config.yaml`。跑前记下 `cache/` 里 emotion、features、lyrics、segment、review 文件的修改时间，跑后对比，确认这些缓存没有重算（3.1）。检查 events.json 通过 `validate_events`、`beats` 覆盖全曲、Song_Brief 标题行 BPM 是新值。
4. **可视化**：用户在浏览器里播放两首歌，看鼓点脉冲是否和听到的鼓点对齐、70 秒后是否还有（2.6）。需要时 agent 按项目记忆 `visualizer-headless-chrome-e2e` 做 headless 检查，只确认 `onBeat` 在 70 秒后仍被触发。

## 和 round3 的衔接

- 本 spec 不改 `song-brief-round3-fix` 的文件。
- 复测第 3 步之后，两首歌的高光可能变化：72.0 秒的候选消失后，Lay Down 01:12、Black Sorrow 01:12 / 01:13 这两条可能不在了，别的候选可能补上来。round3 design 里依赖它们的验证样本（Examples 表、Unit Tests 里的 `select_highlights` 时间集合、真实歌曲复测清单）需要按新结果更新。这一步在 round3 写 tasks 前和用户一起做，不在本 spec 的任务里。
