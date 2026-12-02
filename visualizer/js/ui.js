// 极简 UI：底部控制条 + 角落段落名 / 歌词。H 键一键隐藏全部界面（录屏用），空格播放/暂停。

const $ = (id) => document.getElementById(id);

const fmt = (s) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
};

const SECTION_NAMES = { intro: 'INTRO', verse: 'VERSE', chorus: 'CHORUS', bridge: 'BRIDGE', outro: 'OUTRO' };
const SHOT_NAMES = { wide: 'GRAVEYARD VIEW', orbit: 'CIRCLING', sweep: 'SKIMMING THE CIRCLE', tunnel: 'FROM ABOVE' };

export class UI {
  constructor(handlers) {
    this.h = handlers;
    this.el = {
      audioFile: $('audioFile'), eventsFile: $('eventsFile'), play: $('play'),
      seek: $('seek'), time: $('time'), showInfo: $('showInfo'),
      song: $('song'), section: $('section'), mode: $('mode'), lyric: $('lyric'), toast: $('toast'),
    };
    this.dragging = false;
    this._lyricText = null;
    this._sectionText = null;
    this._toastTimer = 0;

    this.el.audioFile.addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) handlers.onAudio(f);
      e.target.value = '';
    });
    this.el.eventsFile.addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) handlers.onEvents(f);
      e.target.value = '';
    });
    this.el.play.addEventListener('click', () => handlers.onToggle());
    this.el.seek.addEventListener('input', () => { this.dragging = true; });
    this.el.seek.addEventListener('change', () => {
      this.dragging = false;
      handlers.onSeek(this.el.seek.value / 1000);
    });
    this.el.showInfo.addEventListener('change', () => {
      document.body.classList.toggle('no-info', !this.el.showInfo.checked);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
      if (e.code === 'KeyH') document.body.classList.toggle('ui-hidden');
      else if (e.code === 'Space') { e.preventDefault(); handlers.onToggle(); }
    });
  }

  setReady(ready) {
    this.el.play.disabled = !ready;
    this.el.seek.disabled = !ready;
  }

  setPlaying(p) { this.el.play.textContent = p ? 'Pause' : 'Play'; }

  setSong(text) { this.el.song.textContent = text; }

  setMode(text) { this.el.mode.textContent = text; }

  toast(msg, ms = 4000) {
    const t = this.el.toast;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  /** 每帧调用：进度、段落标签、歌词。 */
  tick(cur, dur, section, shot, lyric) {
    if (!this.dragging && dur > 0) this.el.seek.value = String(Math.round((cur / dur) * 1000));
    const timeText = `${fmt(cur)} / ${fmt(dur)}`;
    if (this.el.time.textContent !== timeText) this.el.time.textContent = timeText;

    const sec = section
      ? `${SECTION_NAMES[section.type] || section.type.toUpperCase()}  ${String(section.index + 1).padStart(2, '0')}/${String(section.count).padStart(2, '0')}  ·  ${SHOT_NAMES[shot]}`
      : `AUTO  ·  ${SHOT_NAMES[shot]}`;
    if (sec !== this._sectionText) { this._sectionText = sec; this.el.section.textContent = sec; }

    const text = lyric ? lyric.text.trim() : '';
    if (text !== this._lyricText) {
      this._lyricText = text;
      const l = this.el.lyric;
      l.classList.remove('show');
      // 下一帧再淡入，形成换行时的轻微淡变
      requestAnimationFrame(() => {
        l.textContent = text;
        l.classList.toggle('key', !!(lyric && lyric.key));
        if (text) l.classList.add('show');
      });
    }
  }
}
