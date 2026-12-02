// 宏观导演：读取 Phase 0 产出的 events.json，按播放时间给出
// 响度/唤醒度/效价曲线值、当前段落、越过的鼓点和高光、当前歌词。

const SECTION_TYPES = new Set(['intro', 'verse', 'chorus', 'bridge', 'outro']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 校验最关键的字段；返回问题路径列表（空数组 = 可用）。 */
export function checkEvents(obj) {
  const bad = [];
  if (!obj || typeof obj !== 'object') return ['<root>'];
  if (!Array.isArray(obj.beats)) bad.push('beats');
  const c = obj.curves;
  if (!c || typeof c !== 'object') bad.push('curves');
  else {
    if (!isNum(c.step_sec) || c.step_sec <= 0) bad.push('curves.step_sec');
    for (const k of ['arousal', 'valence', 'loudness']) if (!Array.isArray(c[k])) bad.push(`curves.${k}`);
  }
  if (!Array.isArray(obj.sections)) bad.push('sections');
  return bad;
}

// 第一个 > t 的下标
function upperBound(arr, t, key = (x) => x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(arr[mid]) <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export class Director {
  constructor() { this.ev = null; }

  get active() { return this.ev !== null; }

  set(obj) {
    const c = obj.curves;
    this.ev = {
      title: obj.title || '',
      artist: obj.artist || '',
      duration: isNum(obj.duration) ? obj.duration : 0,
      bpm: isNum(obj.bpm) && obj.bpm > 0 ? obj.bpm : 120,
      beats: obj.beats.filter(isNum).sort((a, b) => a - b),
      step: c.step_sec,
      loudness: c.loudness, arousal: c.arousal, valence: c.valence,
      sections: obj.sections
        .filter((s) => isNum(s.start) && isNum(s.end))
        .map((s) => ({ ...s, type: SECTION_TYPES.has(s.type) ? s.type : 'verse' }))
        .sort((a, b) => a.start - b.start),
      highlights: (obj.highlights || [])
        .filter((h) => isNum(h.time))
        .map((h) => ({ time: h.time, lead: isNum(h.lead_sec) ? h.lead_sec : 0,
                       intensity: isNum(h.intensity) ? h.intensity : 0.7 }))
        .sort((a, b) => a.time - b.time),
      lyrics: (obj.lyrics || []).filter((l) => isNum(l.time)).sort((a, b) => a.time - b.time),
    };
    this._lastT = null;
  }

  clear() { this.ev = null; }

  /** 曲线线性插值（采样点 i 位于 i * step_sec 秒）。 */
  curve(name, t) {
    const arr = this.ev[name];
    if (!arr || arr.length === 0) return 0.5;
    const pos = t / this.ev.step;
    if (pos <= 0) return arr[0];
    const last = arr.length - 1;
    if (pos >= last) return arr[last];
    const i = Math.floor(pos), f = pos - i;
    return arr[i] * (1 - f) + arr[i + 1] * f;
  }

  sectionAt(t) {
    const s = this.ev.sections;
    if (s.length === 0) return null;
    const i = upperBound(s, t, (x) => x.start) - 1;
    const idx = Math.max(0, i);
    return { ...s[idx], index: idx, count: s.length };
  }

  lyricAt(t) {
    const l = this.ev.lyrics;
    const i = upperBound(l, t, (x) => x.time) - 1;
    return i >= 0 ? l[i] : null;
  }

  /**
   * 推进到时间 t：返回 (lastT, t] 区间内越过的鼓点与高光。
   * 跳转（倒退或一次前进超过 0.5 s）时只重新定位，不补发事件。
   */
  advance(t) {
    const out = { beats: [], highlights: [] };
    const prev = this._lastT;
    this._lastT = t;
    if (prev === null || t < prev || t - prev > 0.5) return out;
    const { beats, highlights } = this.ev;
    for (let i = upperBound(beats, prev); i < beats.length && beats[i] <= t; i++) out.beats.push(beats[i]);
    for (let i = upperBound(highlights, prev, (h) => h.time); i < highlights.length && highlights[i].time <= t; i++) {
      out.highlights.push(highlights[i]);
    }
    return out;
  }

  /** 高光前的蓄力量 0..1：在 [time - lead, time) 内随进度 ease-in 增长。 */
  charge(t) {
    let c = 0;
    for (const h of this.ev.highlights) {
      if (h.lead <= 0 || t < h.time - h.lead || t >= h.time) continue;
      const k = (t - (h.time - h.lead)) / h.lead;
      c = Math.max(c, h.intensity * k * k);
    }
    return c;
  }
}
