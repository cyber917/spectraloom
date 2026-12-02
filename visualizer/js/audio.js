// 音频引擎：负责播放本地音频文件，并用 AnalyserNode 每帧读取频谱、
// 计算低频能量 / 响度 / 鼓点（实时 onset），供可视化和"无 JSON 降级模式"使用。

const FFT_SIZE = 2048;
const F_MIN = 40;      // 圆环映射的最低频率 (Hz)
const F_MAX = 11000;   // 圆环映射的最高频率 (Hz)

// 帧率无关的指数平滑系数：k 为"每秒趋近速度"
export const damp = (k, dt) => 1 - Math.exp(-k * dt);

export class AudioEngine {
  /** @param {number} halfBins 半个圆环需要的频段数（另一半镜像） */
  constructor(halfBins) {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.ctx = null;
    this.analyser = null;
    this.halfBins = halfBins;
    this.loaded = false;
    this.url = null;

    this.freq = null;                               // Uint8 原始频谱
    this.time = null;                               // Uint8 时域波形
    this.spectrum = new Float32Array(halfBins);     // 平滑后的半圈频谱 0..1
    this._target = new Float32Array(halfBins);
    this._ranges = null;                            // 每个频段对应的 [binStart, binEnd)
    this._peak = 0.35;                              // 自动增益的滑动峰值（慢降，保留段落间的真实响度反差）

    // 供导演使用的实时特征（0..1）
    this.bass = 0;        // 低频能量（瞬时）
    this.level = 0;       // 整体响度（平滑）
    this.rms = 0;         // 本帧瞬时响度（不平滑，给画面做快响应）
    this.energyShort = 0; // ~0.4 s 能量
    this.energyLong = 0;  // ~5 s 能量

    // 每帧的实时重音结果（只在触发的那一帧非 0）
    this.kick = 0;        // 通道 A：低频重鼓 0..1
    this.flux = 0;        // 通道 B：中高频重音（军鼓 / 镲 / 铜管 / 吉他 / 人声爆点）0..1
    this.accent = 0;      // max(kick, flux)
    this.isDrop = false;  // 实时高潮炸点（触发那一帧为 true）

    // 通道 A 状态
    this._bassAvg = 0;
    this._bassDev = 0.05;
    this._prevBass = 0;
    this._riseAvg = 0;
    this._riseDev = 0.01;
    this._lastKick = -1;
    // 通道 B 状态
    this._prevFreq = null;
    this._fluxAvg = 0;
    this._fluxDev = 0.004;
    this._lastFlux = -1;
    this._lastDrop = -10;
    this._wasActive = false;  // 暂停 → 播放的第一帧只记录基线，不判重音（避免假触发）
    this._clock = 0;
  }

  /** 首次用户手势时创建 AudioContext（浏览器自动播放策略要求）。 */
  ensureContext() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    const src = this.ctx.createMediaElementSource(this.el);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = 0.22;  // 低平滑：保留鼓点瞬态前沿；画面平滑在下面手动做
    src.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this._prevFreq = new Uint8Array(this.analyser.frequencyBinCount);
    this.time = new Uint8Array(this.analyser.fftSize);
    this._buildRanges(this.ctx.sampleRate);
  }

  // 对数频率映射：把 F_MIN..F_MAX 分成 halfBins 段，每段取若干 FFT bin 的平均
  _buildRanges(sampleRate) {
    const binHz = sampleRate / FFT_SIZE;
    const maxBin = this.analyser.frequencyBinCount - 1;
    this._ranges = [];
    for (let i = 0; i < this.halfBins; i++) {
      const f0 = F_MIN * Math.pow(F_MAX / F_MIN, i / this.halfBins);
      const f1 = F_MIN * Math.pow(F_MAX / F_MIN, (i + 1) / this.halfBins);
      const b0 = Math.min(maxBin, Math.floor(f0 / binHz));
      const b1 = Math.min(maxBin + 1, Math.max(b0 + 1, Math.ceil(f1 / binHz)));
      this._ranges.push([b0, b1]);
    }
    this._bassRange = [Math.max(1, Math.floor(35 / binHz)), Math.ceil(160 / binHz)];
    this._fluxRange = [Math.ceil(160 / binHz), Math.min(maxBin + 1, Math.ceil(8000 / binHz))];
  }

  async load(file) {
    this.ensureContext();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(file);
    this.el.src = this.url;
    await new Promise((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const bad = () => { cleanup(); reject(new Error('无法解码这个音频文件')); };
      const cleanup = () => {
        this.el.removeEventListener('loadedmetadata', ok);
        this.el.removeEventListener('error', bad);
      };
      this.el.addEventListener('loadedmetadata', ok);
      this.el.addEventListener('error', bad);
    });
    this.loaded = true;
  }

  async play() {
    if (!this.loaded) return;
    this.ensureContext();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    await this.el.play();
  }

  pause() { this.el.pause(); }
  get playing() { return this.loaded && !this.el.paused && !this.el.ended; }
  get currentTime() { return this.el.currentTime || 0; }
  get duration() { return Number.isFinite(this.el.duration) ? this.el.duration : 0; }
  seek(t) { if (this.loaded) this.el.currentTime = Math.max(0, Math.min(t, this.duration)); }

  /**
   * 每帧调用。返回本帧的综合实时重音强度 0..1（没有则 0），与旧版 update() 的返回值兼容。
   * 同时更新 this.kick / this.flux / this.accent / this.rms / this.isDrop。
   */
  update(dt) {
    this._clock += dt;
    const active = this.analyser && this.playing;
    const half = this.halfBins;
    this.kick = 0;
    this.flux = 0;
    this.accent = 0;
    this.isDrop = false;

    let rms = 0;
    if (active) {
      this.analyser.getByteFrequencyData(this.freq);
      this.analyser.getByteTimeDomainData(this.time);

      // 响度（RMS），先算出来给频谱的动态包络用
      let sum = 0;
      for (let i = 0; i < this.time.length; i++) {
        const x = (this.time[i] - 128) / 128;
        sum += x * x;
      }
      rms = Math.min(1, Math.sqrt(sum / this.time.length) * 2.0);

      let framePeak = 0;
      for (let i = 0; i < half; i++) {
        const [b0, b1] = this._ranges[i];
        let s = 0;
        for (let b = b0; b < b1; b++) s += this.freq[b];
        let v = s / ((b1 - b0) * 255);
        v *= 0.8 + 0.7 * (i / half);   // 高频能量天然偏小，做一点倾斜补偿
        this._target[i] = v;
        if (v > framePeak) framePeak = v;
      }
      // 自动增益：峰值快升、很慢地降，下限 0.35。安静段不会被拉满
      this._peak = Math.max(framePeak, this._peak * Math.exp(-dt * 0.12), 0.35);
      // 真实动态包络：安静段自然收着，高潮段自然放大 2–3 倍
      const dyn = 0.25 + 0.75 * Math.min(1, rms * 1.4);
      for (let i = 0; i < half; i++) {
        const v = Math.min(1, this._target[i] / this._peak) * dyn;
        this._target[i] = Math.pow(v, 1.5);
      }
    } else {
      this._target.fill(0);
    }

    // 帧间平滑：上升快、下降慢 → 有机的呼吸感而不是锯齿闪烁
    const up = damp(22, dt), down = damp(7, dt);
    for (let i = 0; i < half; i++) {
      const c = this.spectrum[i], t = this._target[i];
      this.spectrum[i] = c + (t - c) * (t > c ? up : down);
    }

    if (!active) {
      this.bass *= 1 - damp(4, dt);
      this.level *= 1 - damp(2, dt);
      this.rms *= 1 - damp(8, dt);
      this.energyShort *= 1 - damp(2, dt);
      this.energyLong *= 1 - damp(0.3, dt);
      this._wasActive = false;
      return 0;
    }

    this.rms = rms;
    this.level += (rms - this.level) * damp(6, dt);
    this.energyShort += (rms - this.energyShort) * damp(2.5, dt);
    this.energyLong += (rms - this.energyLong) * damp(0.2, dt);

    // ---------------- 通道 A：低频 Kick 瞬态（35–160 Hz）
    const [lb0, lb1] = this._bassRange;
    let bs = 0;
    for (let b = lb0; b < lb1; b++) bs += this.freq[b];
    const bass = bs / ((lb1 - lb0) * 255);
    const bassRise = Math.max(0, bass - this._prevBass);   // 帧间正向突变：均值被连续重鼓抬高时也能踩到
    this._prevBass = bass;
    this.bass = bass;
    const diff = bass - this._bassAvg;
    const levelThresh = Math.max(0.05, this._bassDev * 1.6);
    const riseThresh = Math.max(0.02, this._riseAvg + 2.2 * this._riseDev);

    // ---------------- 通道 B：中高频 Spectral Flux（160 Hz – 8 kHz）
    const [fb0, fb1] = this._fluxRange;
    const freq = this.freq, prev = this._prevFreq;
    let fs = 0;
    for (let b = fb0; b < fb1; b++) {
      const d = freq[b] - prev[b];
      if (d > 0) fs += d;
    }
    const flux = fs / ((fb1 - fb0) * 255);
    prev.set(freq);
    const fluxThresh = Math.max(0.004, this._fluxAvg + 2.4 * this._fluxDev);

    // 暂停 / 刚开始播放的第一帧：只建立基线
    const warm = this._wasActive;
    this._wasActive = true;

    if (warm) {
      // 低频：要么明显高于均值（旧规则），要么帧间陡升且不低于均值
      const byLevel = diff > levelThresh;
      const byRise = bassRise > riseThresh && diff > -0.25 * levelThresh;
      if ((byLevel || byRise) && bass > 0.22 && this._clock - this._lastKick > 0.13) {
        this._lastKick = this._clock;
        const score = Math.max(diff / levelThresh, bassRise / riseThresh);
        const sharp = Math.min(1, Math.max(0, score - 1) / 2);
        this.kick = Math.min(1, (0.35 + 0.65 * sharp) * (0.55 + 0.6 * bass));
      }
      // 中高频：正向频谱增量显著高于自适应均值 + 偏差
      if (flux > fluxThresh && rms > 0.04 && this._clock - this._lastFlux > 0.14) {
        this._lastFlux = this._clock;
        const sharp = Math.min(1, (flux / fluxThresh - 1) / 1.5);
        this.flux = Math.min(1, (0.35 + 0.65 * sharp) * (0.55 + 0.6 * Math.min(1, rms * 1.4)));
      }
    }

    // 触发判断之后再更新统计量，避免这次重音抬高自己的阈值
    this._bassAvg += diff * damp(1.2, dt);
    this._bassDev += (Math.abs(diff) - this._bassDev) * damp(1.0, dt);
    const rd = bassRise - this._riseAvg;
    this._riseAvg += rd * damp(1.5, dt);
    this._riseDev += (Math.abs(rd) - this._riseDev) * damp(1.2, dt);
    const fd = flux - this._fluxAvg;
    this._fluxAvg += fd * damp(1.5, dt);
    this._fluxDev += (Math.abs(fd) - this._fluxDev) * damp(1.2, dt);

    this.accent = Math.max(this.kick, this.flux);

    // ---------------- 实时 Drop：短时能量突然明显高于长时均值，且伴随强重音
    if (this.energyShort > this.energyLong * 1.4 && rms > 0.35 && this.accent > 0.45
        && this._clock - this._lastDrop > 4) {
      this._lastDrop = this._clock;
      this.isDrop = true;
    }
    return this.accent;
  }
}
