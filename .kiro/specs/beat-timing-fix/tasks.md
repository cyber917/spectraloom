# Implementation Plan

说明：所有测试命令都在项目根目录运行，格式为 `PYTHONPATH=src python -m pytest <路径> -q`。新测试沿用 pytest + hypothesis、`deadline=None`。本轮的新测试用 `test_beat_timing_` 开头的文件名，不要覆盖其他轮次的文件。

**负载控制（用户要求，每个任务都适用）**：用户的电脑之前因为跑完整测试和真实音频分析过热。
- 每个任务只运行与本任务相关的单个测试文件，不要运行完整测试套件，不要并行开多个进程。跑完一个命令再开始下一个。
- 新测试不读真实音频，也不调用真实 essentia。essentia 用假模块代替；音频用几秒长的小数组；流水线测试用照抄 `tests/unit/test_cli_examples.py` 的假依赖（60 秒 16 kHz 正弦波、假情绪模型、假 LLM、假歌词），这些在现有单元测试里已经在跑，负载小。
- 任务 4（单独跑 essentia 集成测试、完整测试套件）和任务 5（真实歌曲）执行前必须先征得用户同意。
- 开始任务 3 之前，先问用户要不要跑一次完整测试套件记下修复前基线；用户不同意就跳过，任务 4 时以「没有新的失败」为准。

**假 essentia 的做法（任务 1、2、3 共用，写成测试文件里的 fixture）**：用 `monkeypatch.setitem(sys.modules, "essentia", fake)` 和 `monkeypatch.setitem(sys.modules, "essentia.standard", fake_std)`，并设 `fake.standard = fake_std`。`fake_std.RhythmExtractor2013(method=...)` 返回一个可调用对象：记下收到的采样（长度、dtype、是否连续），按 0.5 秒间隔在 `[0, n / 44100)` 里生成拍点，返回 `(120.0, ticks, 3.5, [], [])`。需要时可以让它抛错或拒绝被构造。

- [x] 1. 写缺陷探索测试（修复前运行）
  - **Property 1: Bug Condition** - 节拍分析的时间尺度和缓存失效
  - **CRITICAL**：这些测试在未修复的代码上必须失败，失败就说明缺陷确实存在
  - **测试失败时不要去改测试，也不要去改代码**
  - **NOTE**：测试里写的是修复后应有的行为；修复完成后它们会通过
  - 新建 `tests/unit/test_beat_timing_units.py`，本任务的测试函数名都以 `test_bug_` 开头。修复后才有的函数（`to_analysis_rate`、`RHYTHM_SR`）用 `hasattr` 判断，不存在时让对应断言失败，不要让导入错误把整个文件拖垮
  - 用例 1，时间尺度（1.1）：16 kHz、4 秒的零数组做成 `LoadedAudio`，假 essentia 下调用 `analyze_rhythm`。断言 essentia 收到的采样数为 176400 ± 1，输出的最后一拍在 [3.5, 4.0] 内。预期修复前：收到 64000 个采样，最后一拍约 1.0 秒
  - 用例 2，旧 rhythm 缓存（1.4）：照 `test_cli_examples.py` 的 `ws` fixture 建临时配置和假音频文件；用 `audio_content_hash` 算哈希，按修复前的参数 `{}` 往临时缓存里写一条 rhythm 结果（BPM 60、拍点只有 `[0.5, 1.0]`、其余字段照 `pipeline.rhythm()` 的格式）。然后用假 loader（不注入 `Deps.rhythm`）和假 essentia 通过 `pipeline.run_stage("rhythm", ...)` 跑。断言结果的拍点不是 `[0.5, 1.0]`。预期修复前读到这条旧缓存
  - 用例 3，高光缓存（1.4）：用假依赖跑 `run_stage("highlights", ...)`，注入的假 rhythm 先返回拍点 A（0.5 秒间隔、覆盖 60 秒）；再把假 rhythm 换成拍点 B（只到 20 秒），带 `force=["rhythm"]` 重跑。用 `monkeypatch` 包住 `musicfeel.stages.highlight_detector.detect_candidates` 数调用次数。断言第二次也调用了（共 2 次）。预期修复前只有 1 次
  - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程
  - 运行 `PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q -k bug`
  - **EXPECTED OUTCOME**：三个用例都失败（这是对的，说明缺陷存在）
  - 把每个用例的反例写进测试文件顶部注释（例如「essentia 收到 64000 个采样，最后一拍 1.0 秒」「读到参数为 {} 的旧拍点」「拍点变了 detect_candidates 只调用 1 次」），对照 design.md「Hypothesized Root Cause」确认
  - 如果某个用例在未修复代码上意外通过，说明根因分析有误，先停下来报告，不要继续往下做
  - _Requirements: 1.1, 1.4_

- [x] 2. 写保持不变测试（修复前运行）
  - **Property 4: Preservation** - 44.1 kHz 输入、错误处理、注入的假节拍和其他阶段的缓存参数不变
  - **IMPORTANT**：先观察，后断言。先在未修复代码上跑，记下实际结果，再写成断言
  - 在 `tests/unit/test_beat_timing_units.py` 里加，本任务的测试函数名都以 `test_keep_` 开头：
    - 44.1 kHz 输入（3.2）：44.1 kHz、1 秒的随机 float32 数组，假 essentia 收到的采样与输入逐个相等（`np.array_equal`）
    - 错误处理（3.3）：假 essentia 调用时抛 `RuntimeError` → `analyze_rhythm` 抛 `AudioError`，`reason == "decode_failed"`；空采样 → 同样的 `AudioError`；`essentia` 导入失败（`sys.modules["essentia.standard"] = None`）→ `ImportError`
    - 注入假节拍（3.4）：注入 `Deps.rhythm` 时跑 `run_stage("rhythm", ...)`，假 essentia 的 `RhythmExtractor2013` 被构造就抛错；断言没有抛错，结果是注入的拍点
    - 其他阶段的缓存参数（3.1）：用 `monkeypatch` 包住 `Cache.cached_stage`，记下每次调用的 `(name, params)`，用假依赖（注入假 rhythm）跑一次 `run_full`。把 params 用 `json.dumps(..., sort_keys=True, default=str)` 序列化，并把临时目录路径替换成 `<TMP>`（`p_emotion` 里有临时目录下的模型路径）。快照存到 `tests/fixtures/beat_timing_params_baseline.json`（目录不存在就新建）；生成快照的代码只在环境变量 `BEAT_TIMING_WRITE_BASELINE=1` 时写文件，在未修复代码上单独跑一次。断言：除 `rhythm` 和 `highlights` 以外，每个阶段的 params 与快照逐字相同；`highlights` 的 params 去掉 `beats` 键后与快照相同
  - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程。生成快照那一次也只跑这一个文件
  - 运行 `BEAT_TIMING_WRITE_BASELINE=1 PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q -k keep`（生成快照），再运行一次不带环境变量的同一命令
  - **EXPECTED OUTCOME**：测试通过（确认要保持的基线行为）
  - _Requirements: 3.1, 3.2, 3.3, 3.4_

- [x] 3. 修复节拍时间尺度（按 design.md「Changes Required」：rhythm_analyzer → pipeline 缓存参数 → 属性测试 → 收紧集成测试断言）

  - [x] 3.1 节拍分析前重采样到 44.1 kHz `src/musicfeel/stages/rhythm_analyzer.py`
    - 新增常量 `RHYTHM_SR = 44100`
    - 新增纯函数 `to_analysis_rate(samples, sr)`：`sr == RHYTHM_SR` 时返回 `np.ascontiguousarray(samples, dtype=np.float32)`（已经符合时不复制）；否则 `librosa.resample(samples, orig_sr=sr, target_sr=RHYTHM_SR, res_type="soxr_hq")` 后同样转成连续 float32。numpy、librosa 在函数里延迟导入
    - `analyze_rhythm`：在现有的输入检查之后、把采样交给 essentia 之前，换成 `to_analysis_rate(samples, audio.sr)`。重采样放在现有的 `try` 里，出错照旧抛 `AudioError(path, "decode_failed")`；`except ImportError: raise` 不变；`postprocess_rhythm` 仍用 `audio.duration`
    - 模块文档字符串写明：essentia 的 RhythmExtractor2013 只按 44.1 kHz 工作，没有采样率参数，所以在这里重采样
    - `postprocess_rhythm`、`BPM_MIN`、`BPM_MAX` 不改
    - 在 `tests/unit/test_beat_timing_units.py` 里加 `to_analysis_rate` 的单元测试（函数名以 `test_rate_` 开头）：16000 Hz、1 秒 → 长度 44100 ± 1、float32、C 连续；48000 Hz、1 秒 → 44100 ± 1；44100 Hz 的 float32 连续数组 → 返回的就是同一个对象或内容逐个相等；float64 输入 → 输出 float32
    - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程
    - 运行 `PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q -k "rate or keep"`
    - _Bug_Condition: isBugCondition(X) = X.sr ≠ 44100_
    - _Expected_Behavior: Property 1：essentia 收到 `round(d × 44100)` ± 1 个采样，拍点是真实秒数_
    - _Preservation: Property 4：sr = 44100 时采样原样交给 essentia；错误处理不变（3.2、3.3）_
    - _Requirements: 2.1, 2.2, 3.2, 3.3_

  - [x] 3.2 缓存参数 `src/musicfeel/pipeline.py`
    - `rhythm()`：`self._cached("rhythm", {}, compute)` 改为 `self._cached("rhythm", {"algo": 2, "analysis_sr": RHYTHM_SR}, compute)`。`RHYTHM_SR` 从 `.stages.rhythm_analyzer` 导入（这个模块顶层不导入 essentia）
    - `highlights()`：`params` 加 `"beats": _digest(self.rhythm().beats)`；`"algo"` 保持 3
    - 不改：`load()`、`audio()`、其他阶段的参数、`run_full`、CLI、events.json 组装
    - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程
    - 运行 `PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q`（这时 `bug`、`keep`、`rate` 三组都应通过；`bug` 组要是还失败，先看是哪一个用例，按 3.6 的说明处理）
    - _Bug_Condition: 1.4 旧缓存被读到、拍点变了高光不重算_
    - _Expected_Behavior: Property 3：rhythm 参数不等于 `{}`；拍点相同则 highlights 参数相同，拍点不同则不同_
    - _Preservation: 其他阶段的缓存参数逐字不变（3.1）；summarize、describe 按高光内容自动跟着变_
    - _Requirements: 2.3, 2.4, 3.1_

  - [x] 3.3 写属性测试
    - **Property 1: Bug Condition** - essentia 收到的是 44.1 kHz 采样；**Property 4: Preservation** - 44.1 kHz 输入原样传递
    - 新建 `tests/property/test_beat_timing_properties.py`，文件头注释写 `Feature: beat-timing-fix, Property 1` 和 `Property 4`；`max_examples=30`、`deadline=None`；假 essentia 同任务 1（在测试文件里再写一份，或放进 `tests/helpers/` 下的新文件，不要改已有 helper）
    - Property 1：sr 取 {8000, 16000, 22050, 32000, 44100, 48000}，时长 0.5–3.0 秒（按 0.1 秒取整，样本数 = round(d × sr)），全零 float32 数组。断言 essentia 收到的采样数 = round(d × 44100) ± 1，输出的最后一拍在 [d − 0.5, d] 内
    - Property 4：sr = 44100，随机 float32 数组（长度 ≤ 3 × 44100），essentia 收到的采样与输入逐个相等
    - hypothesis 在函数级 fixture 下会警告，假 essentia 改用 `with` 语句里的 `monkeypatch.context()` 或在测试体内手动替换 `sys.modules` 并在 `finally` 里恢复
    - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程
    - 运行 `PYTHONPATH=src python -m pytest tests/property/test_beat_timing_properties.py -q`
    - **EXPECTED OUTCOME**：测试通过；不通过时修 `to_analysis_rate` 或 `analyze_rhythm`，不要放宽测试
    - _Requirements: 2.1, 3.2_

  - [x] 3.4 收紧 essentia 集成测试的断言 `tests/integration/test_end_to_end.py`
    - 只改 `test_real_essentia_load_and_rhythm` 最后的 `assert res.bpm is None or 60 <= res.bpm <= 200`，改为三项：`res.bpm == pytest.approx(120, abs=3)`（原定 ± 2，实测 117.7，用户同意放宽）；`res.beats[-1] >= 19.0`；相邻拍点间隔的中位数 `== pytest.approx(0.5, abs=0.02)`（先断言 `len(res.beats) >= 2`）
    - 不改这个文件里的其他测试、合成音轨的写法和 `integration` 标记
    - 这个子任务只改代码，不运行。运行放在任务 4，先征得用户同意
    - _Requirements: 2.5_

  - [x] 3.5 确认缺陷探索测试现在通过
    - **Property 1: Expected Behavior** - 节拍分析的时间尺度和缓存失效
    - **IMPORTANT**：重新运行任务 1 的同一批测试，不要另写新测试
    - **负载控制**：只运行这一个测试文件，不要运行完整测试套件，不要并行开多个进程
    - 运行 `PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q -k bug`
    - **EXPECTED OUTCOME**：测试通过（说明缺陷已修好）
    - 用例 3 仍失败时，先确认 `highlights()` 的 params 是在读缓存之前用 `self.rhythm()` 算出来的，而且 `force=["rhythm"]` 确实让假 rhythm 重新被调用；不要去改 `detect_candidates`
    - _Requirements: 2.1, 2.4_

  - [x] 3.6 确认保持不变测试和相关的现有测试仍然通过
    - **Property 4: Preservation**
    - **IMPORTANT**：重新运行任务 2 的同一批测试，不要另写新测试，也不要重新生成快照
    - **负载控制**：下面的文件一次只跑一个，跑完一个再跑下一个，不要运行完整测试套件，不要并行
    - 依次运行：
      - `PYTHONPATH=src python -m pytest tests/unit/test_beat_timing_units.py -q -k keep`
      - `PYTHONPATH=src python -m pytest tests/property/test_prop_03_rhythm_postprocess.py -q`
      - `PYTHONPATH=src python -m pytest tests/unit/test_cli_examples.py -q`（数 rhythm 调用次数的断言预期不变）
      - `PYTHONPATH=src python -m pytest tests/property/test_prop_32_pipeline_idempotent.py -q`
      - `PYTHONPATH=src python -m pytest tests/unit/test_cache_examples.py -q`
      - `PYTHONPATH=src python -m pytest tests/unit/test_smoke.py -q`
    - **EXPECTED OUTCOME**：全部通过。有失败时先报告，说明是哪个断言、和本轮改动的关系，不要为了通过去改现有测试的期望值
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.9_

- [x] 4. Checkpoint - 集成测试和完整测试套件
  - **执行前必须先征得用户同意。** 两步分开问，用户同意之前不要运行
  - 第 1 步（负载小，20 秒合成音轨，跑真实 essentia）：`PYTHONPATH=src python -m pytest "tests/integration/test_end_to_end.py::test_real_essentia_load_and_rhythm" -m integration -q`。预期通过；不通过时把实际的 BPM、最后一拍、拍间隔中位数报告给用户，不要放宽断言
  - 第 2 步（重负载）：`PYTHONPATH=src python -m pytest tests -q`，不要加并行参数，不要同时开其他进程。预期：修复前基线（如果记过）加上本轮新增测试全部通过，`1 deselected` 仍是那个集成测试；标为 xfail 的测试仍为 xfail 或转为通过，没有新的失败
  - 有失败时先报告给用户，修复后只重跑失败的那个测试文件；要再跑完整套件时重新征得用户同意
  - _Requirements: 2.5, 3.9_

- [ ] 5. 用 Lay Down 和 Black Sorrow 复测（需要用户参与，每一步执行前都要征得用户同意，一首一首来）
  - 音频在 `/Users/nian/Desktop/output/`：`Caravan Palace - Lay Down.mp3`、`박병훈 - Black Sorrow (비비노스 - 에이스테 Original Soundtrack Part.4).mp3`
  - 第 1 步，只跑节拍（agent 可以跑，不需要 LLM，会解码一次音频并跑 essentia）：`PYTHONPATH=src python -m musicfeel.cli rhythm "<mp3>" --title "<歌名>" --artist "<歌手>" --config config.yaml`。读 `cache/` 下这首歌目录里新的 rhythm JSON，报告：拍数、第一拍、最后一拍、时长、BPM、拍间隔中位数；检查最后一拍离时长不超过 5 秒（结尾静音时用 features 缓存里的 `loudness_db` 解释），拍数 − 1 和（最后一拍 − 第一拍）× BPM / 60 相差不超过 10%（2.2）。把 BPM 报给用户，请用户凭耳朵判断是否明显快了一倍或慢了一半；不对就先停下来，讨论是否改成 design.md 的方向 B
  - 第 2 步，重算密度候选（只读 JSON，负载很低）：用新拍点和时长调用 `highlight_detector._density_changes`，列出所有候选，看 72.0 秒那条是否消失；还在的话，列出 68–72、72–76 秒两个窗口的拍数来解释（2.3）
  - 第 3 步，完整重跑（用户在自己的终端跑，需要 `LLM_API_KEY`，agent 不打印也不保存密钥）：`PYTHONPATH=src python -m musicfeel.cli run "<mp3>" --title "<歌名>" --artist "<歌手>" --config config.yaml`。跑之前 agent 记下这首歌 `cache/` 目录里 emotion、features、lyrics、segment、review 文件的修改时间；跑完对比，确认这些没有重写（3.1）。检查 events.json 通过 `validate_events`、`beats` 覆盖全曲、Song_Brief 标题行的 BPM 是新值（3.6）
  - 第 4 步，可视化：用户在浏览器里播放两首歌，看鼓点脉冲是否和听到的鼓点对齐、70 秒以后是否还有（2.6）。需要时 agent 按项目记忆 `visualizer-headless-chrome-e2e` 做 headless 检查，只确认 `onBeat` 在 70 秒后仍被触发；浏览器端的 `liveOnset` 分开看，不算本轮结果
  - 复测完把两首歌高光的变化（哪些消失、哪些新出现、时间）整理给用户，供 round3 更新验证样本时用。本任务不改 round3 的文件
  - _Requirements: 2.2, 2.3, 2.6, 3.1, 3.6, 3.8_
