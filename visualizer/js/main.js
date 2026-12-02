// 入口：把音频引擎、events.json 导演、三层粒子、相机状态机和 UI 串起来，跑渲染循环。
//
// 每帧数据流：
//   AudioEngine(频谱 / 实时重音 kick+flux / Drop) ─┐
//   Director(events.json 曲线/节拍网格/高光/段落) ──┴→ 驱动量 S → Planet / RingTrail(星环) / Shards / Shockwaves / Stardust / CameraDirector
//
// 两条重音轨同时生效：events.json 的 beats 只给轻律动（onGridBeat），
// 真正「踩点」的冲击来自实时重音 audio.accent（onAccent）。段落 → S.climax 档位，决定收与炸的幅度。

import * as THREE from 'three';
import { AudioEngine, damp } from './audio.js';
import { Director, checkEvents } from './director.js';
import { RingTrail, HALF } from './rings.js';
import { Shards } from './shards.js';
import { Shockwaves } from './shockwave.js';
import { Planet } from './planet.js';
import { Stardust } from './stardust.js';
import { Ghosts } from './ghosts.js';
import { CameraDirector } from './camera.js';
import { UI } from './ui.js';

const BG = 0x050807;                                // 墨绿黑；雾色跟随它
const FOG_DENSITY = 0.028;                          // 墓地夜雾：主歌时的浓度
const FOG_CLEAR = 0.019;                            // 副歌 / 爆闪时收薄，画面瞬间通透
const BG_COLOR = new THREE.Color(BG);
// 爆闪时背景短暂亮到的颜色：#0F241C 带一丝冷紫
const BG_FLASH = new THREE.Color('#0F241C').lerp(new THREE.Color('#A78BFA'), 0.07);
// 幽灵三色
const PALE = new THREE.Color('#EAF6F0');            // 惨白：魂球、幽灵
const GHOST_GREEN = new THREE.Color('#7CFFB2');     // 幽绿：招魂圈
const SPIRIT_PURPLE = new THREE.Color('#A78BFA');   // 冷紫：碎片
// valence 微调目标：低 → 冷紫，高 → 惨白（幅度随 climax 放宽到最高 35%）
const VALENCE_LOW = SPIRIT_PURPLE;
const VALENCE_HIGH = PALE;
const PLANET_R = 3;                                  // 星球基准半径，相机机位也按它缩放
const LIGHT = new THREE.Vector3(-0.75, 0.35, 0.55).normalize();  // 太阳方向
const ORIGIN = new THREE.Vector3();

// ---------------------------------------------------------------- three 基础
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(BG, 1);
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(BG, FOG_DENSITY);
const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.05, 600);

const audio = new AudioEngine(HALF);
const director = new Director();
const rings = new RingTrail(scene, pixelRatio, LIGHT);
const planet = new Planet(scene, pixelRatio, LIGHT, HALF, BG);
const shards = new Shards(scene);
const shockwaves = new Shockwaves(scene);
const dust = new Stardust(scene, pixelRatio);
const ghosts = new Ghosts(scene, PALE);
const cam = new CameraDirector(camera);

// ---------------------------------------------------------------- 驱动量（全部 0..1 且平滑过）
const S = {
  loud: 0.4, fastLoud: 0, arousal: 0.35, valence: 0.5,
  pulse: 0, impact: 0, charge: 0, flash: 0, climax: 0, idle: 1,
  tint: new THREE.Color(1, 1, 1),
};
const ringSpec = new Float32Array(HALF);
let section = null;
// 段落 → 高潮档位
const CLIMAX_BY_SECTION = { intro: 0, outro: 0, verse: 0.22, bridge: 0.5, chorus: 1 };
let prevSection = null;       // 上一帧的段落（检测切入 chorus）
let prevMt = 0;
let planetRNow = PLANET_R;    // 当前魂球半径（冲击波从它外缘出发）
let lastHighlightWall = -99;  // 上次大爆发的时刻（墙钟），防止 Drop / 进副歌和 JSON 高光叠在一起
let lastWaveWall = -99;       // 上次重音冲击波的时刻，避免频闪
let autoHighlightAt = -1;     // 进副歌后稍等一下再自动爆发（让 JSON 高光优先）
let livePeak = 0.3;           // 无 JSON 模式：实时能量的滑动峰值
const bgNow = new THREE.Color(BG);

// ---------------------------------------------------------------- UI 与文件加载
const ui = new UI({
  async onAudio(file) {
    ui.toast(`Summoning “${file.name}”…`, 2000);
    try {
      await audio.load(file);
      cam.resetAuto();
      livePeak = 0.3;
      ui.setReady(true);
      ui.setPlaying(false);
      if (!director.active) ui.setSong(file.name.replace(/\.[^.]+$/, ''));
      checkDurationMatch();
      await togglePlay();
    } catch (err) {
      ui.toast(`Could not summon this audio: ${err.message}`);
    }
  },
  async onEvents(file) {
    try {
      applyEvents(JSON.parse(await file.text()), file.name);
    } catch (err) {
      ui.toast(`Could not read events.json: ${err.message}`);
    }
  },
  onToggle: () => togglePlay(),
  onSeek: (frac) => audio.seek(frac * audio.duration),
});

function applyEvents(obj, label) {
  const bad = checkEvents(obj);
  if (bad.length) {
    ui.toast(`events.json has missing or bad fields: ${bad.join(', ')}. Staying in live-audio mode.`);
    return;
  }
  director.set(obj);
  const ev = director.ev;
  ui.setSong([ev.title, ev.artist].filter(Boolean).join('  —  ') || label);
  ui.setMode(`EVENTS.JSON  ·  ${ev.bpm.toFixed(0)} BPM`);
  checkDurationMatch();
}

function checkDurationMatch() {
  if (!director.active || !audio.loaded || !director.ev.duration) return;
  if (Math.abs(audio.duration - director.ev.duration) > 3) {
    ui.toast(`Heads up: audio is ${audio.duration.toFixed(0)}s but events.json says ${director.ev.duration.toFixed(0)}s. They may be different songs.`, 6000);
  }
}

async function togglePlay() {
  if (!audio.loaded) return;
  try {
    if (audio.playing) audio.pause();
    else await audio.play();
  } catch (err) {
    if (err.name === 'NotAllowedError') ui.toast('The browser blocked autoplay. Press Play to begin.');
    else ui.toast(`Cannot play: ${err.message}`);
  }
}
audio.el.addEventListener('play', () => ui.setPlaying(true));
audio.el.addEventListener('pause', () => ui.setPlaying(false));
audio.el.addEventListener('ended', () => ui.setPlaying(false));

// 可选：?events=<song_id> 直接读取 ../output/<song_id>/events.json（需在项目根目录启动 http.server）
const songParam = new URLSearchParams(location.search).get('events');
if (songParam && /^[\w-]+$/.test(songParam)) {
  fetch(`../output/${songParam}/events.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((obj) => applyEvents(obj, songParam))
    .catch((err) => ui.toast(`Could not load output/${songParam}/events.json: ${err.message}`));
}

// ---------------------------------------------------------------- 事件触发
const rand = (a, b) => a + Math.random() * (b - a);

/** events.json 节拍网格：轻律动，只保持底律（轻脉冲、6–12 个碎片、幽灵轻跳）。 */
function onGridBeat(strength) {
  S.pulse = Math.max(S.pulse, strength);
  ghosts.beat(strength);
  const k = Math.min(1, Math.max(0, (strength - 0.28) / 0.32));
  shards.burst(Math.round(6 + 6 * k), strength, rings, audio.spectrum, 1);
}

/** 实时重音（耳朵听到的鼓点 / 切分 / 爆点）。isKick: 低频重鼓为主，否则是中高频重音。 */
function onAccent(strength, isKick) {
  const lvl = 0.55 + 0.45 * S.climax;          // 主歌收着，副歌放开
  const s = strength * lvl;
  S.pulse = Math.max(S.pulse, 0.45 + 0.75 * s);
  S.impact = Math.max(S.impact, 0.4 + 0.8 * s);
  cam.beatKick(s);
  ghosts.beat(s * 1.2);
  // 速度上限明显低于高光（高光 strength 1.6 + boost 1.0），保持「重音 < 大爆发」的层级
  shards.burst(Math.round(25 + 35 * Math.min(1, s * 1.15)), 0.35 + 0.45 * s, rings, audio.spectrum, 1.05, 0.5 * s);
  if (strength > 0.58 && wall - lastWaveWall > 0.2) {
    lastWaveWall = wall;
    const color = isKick ? GHOST_GREEN : (Math.random() < 0.5 ? SPIRIT_PURPLE : PALE);
    shockwaves.trigger(0.5 + 0.6 * s, color, planetRNow * 1.05, PLANET_R * (3.2 + 1.8 * S.climax), rand(0, 0.28));
  }
}

/** 大爆发：events.json 高光，或实时 Drop / 进副歌。 */
function onHighlight(h) {
  lastHighlightWall = wall;
  autoHighlightAt = -1;
  S.flash = 1;
  S.impact = 1.4;
  S.pulse = Math.max(S.pulse, 1.5);
  ghosts.beat(1 + h.intensity * 0.6);
  const r0 = planetRNow * 1.05;
  shockwaves.trigger(1.3, PALE, r0, 7 * PLANET_R, rand(0.12, 0.32));
  shockwaves.trigger(1.0, Math.random() < 0.65 ? GHOST_GREEN : SPIRIT_PURPLE, r0, 7 * PLANET_R * 0.88,
                     -rand(0.38, 0.7), 0.09);
  shards.burst(Math.round(180 + 140 * h.intensity), 1.6, rings, audio.spectrum, 1.25, 1.0);
  cam.impulse(1.0 + 0.45 * h.intensity);
}

/** 自动爆发（Drop / 进副歌）是否会和 events.json 的高光撞车。 */
function nearJsonHighlight(mt) {
  if (!director.active) return false;
  for (const h of director.ev.highlights) if (h.time > mt - 2.5 && h.time < mt + 1.5) return true;
  return director.charge(mt) > 0.02;
}

// ---------------------------------------------------------------- 主循环
const clock = new THREE.Clock();
let wall = 0;

function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  wall += dt;
  const playing = audio.playing;
  const mt = audio.currentTime;
  audio.update(dt);

  let tLoud, tArousal, tValence, tClimax;
  // 实时相对能量：无 JSON 模式用它映射 climax（峰值一直跟踪，切模式时不用重新学习）
  livePeak = Math.max(audio.energyShort, livePeak * Math.exp(-dt * 0.02), 0.3);
  const liveClimax = Math.min(1, Math.max(0, (audio.energyShort / livePeak - 0.5) / 0.45));
  if (director.active) {
    tLoud = director.curve('loudness', mt);
    tArousal = director.curve('arousal', mt);
    tValence = director.curve('valence', mt);
    if (playing) {
      const hits = director.advance(mt);
      for (let i = 0; i < hits.beats.length; i++) onGridBeat(0.28 + 0.32 * tLoud);
      for (const h of hits.highlights) onHighlight(h);
    }
    S.charge += (director.charge(mt) - S.charge) * damp(10, dt);
    section = director.sectionAt(mt);
    tClimax = section ? (CLIMAX_BY_SECTION[section.type] ?? 0.22) : 0.22;
    // 段落刚从非 chorus 切入 chorus（排除拖动进度条）：稍等 0.35 s，没有 JSON 高光就自动爆发一次
    if (playing && section && section.type === 'chorus' && prevSection && prevSection.type !== 'chorus'
        && Math.abs(mt - prevMt) < 0.5) {
      autoHighlightAt = wall + 0.35;
    }
    cam.fromSection(section, mt, director.ev.bpm);
  } else {
    // 降级：完全由实时音频驱动
    tLoud = Math.min(1, audio.level * 1.15);
    tArousal = Math.min(1, 0.15 + audio.energyLong * 1.3);
    tValence = 0.5;
    tClimax = liveClimax;
    S.charge *= 1 - damp(4, dt);
    section = null;
    cam.fromEnergy(audio, wall, dt);
  }
  prevSection = section;
  prevMt = mt;

  // 实时重音轨：两种模式都生效
  if (playing && audio.accent > 0.35) onAccent(audio.accent, audio.kick > audio.flux);
  // 实时 Drop / 进副歌：补 events.json 高光点之间的空档
  if (playing && audio.isDrop && wall - lastHighlightWall > 3 && !nearJsonHighlight(mt)) {
    onHighlight({ intensity: 0.78 });
  }
  if (autoHighlightAt > 0 && wall >= autoHighlightAt) {
    autoHighlightAt = -1;
    if (playing && wall - lastHighlightWall > 2.5 && !nearJsonHighlight(mt)) onHighlight({ intensity: 0.78 });
  }

  S.loud += (tLoud - S.loud) * damp(3, dt);
  const tFast = playing ? Math.min(1, audio.rms * 1.2) : 0;
  S.fastLoud += (tFast - S.fastLoud) * damp(tFast > S.fastLoud ? 16 : 5, dt);
  S.arousal += (tArousal - S.arousal) * damp(1.2, dt);
  S.valence += (tValence - S.valence) * damp(0.8, dt);
  S.climax += (tClimax - S.climax) * damp(2.5, dt);
  S.pulse *= Math.exp(-dt * 5.5);
  S.impact *= Math.exp(-dt * 10);
  S.flash *= Math.exp(-dt * 2.5);
  S.idle += ((playing ? 0 : 1) - S.idle) * damp(1.5, dt);
  // 快慢响度混合：慢的给段落底色，快的消除高潮慢半拍
  const L = 0.4 * S.loud + 0.6 * S.fastLoud;

  // 效价 + 高潮：每层在自己的幽灵主色上叠冷紫 / 惨白，平时最多 15%，高潮放宽到 35%
  const v = (S.valence - 0.5) * 2;
  const vTarget = v < 0 ? VALENCE_LOW : VALENCE_HIGH;
  const vAmt = Math.min(0.35, 0.15 * Math.min(1, Math.abs(v) * 1.6 + 0.4 * S.climax) * (1 + 1.33 * S.climax));
  S.tint.copy(PALE).lerp(vTarget, vAmt);
  rings.material.uniforms.uTint.value.copy(GHOST_GREEN).lerp(vTarget, vAmt);
  planet.material.uniforms.uTint.value.copy(S.tint);
  shards.material.color.copy(SPIRIT_PURPLE).lerp(vTarget, vAmt);
  ghosts.setColor(S.tint);

  // 背景与雾的瞬态呼吸：爆闪时背景亮起再快速回落；副歌 / 爆闪时雾收薄
  const bgAmt = Math.min(1, Math.pow(S.flash, 1.4) + 0.12 * S.climax * S.fastLoud);
  bgNow.copy(BG_COLOR).lerp(BG_FLASH, bgAmt);
  renderer.setClearColor(bgNow, 1);
  scene.fog.color.copy(bgNow);
  planet.coreMaterial.uniforms.uBg.value.copy(bgNow);
  const clear = Math.min(1, 0.75 * S.climax + S.flash);
  scene.fog.density = FOG_DENSITY + (FOG_CLEAR - FOG_DENSITY) * clear;

  // 未播放时给一点合成呼吸，让画面不至于死寂
  for (let i = 0; i < HALF; i++) {
    ringSpec[i] = audio.spectrum[i] + S.idle * (0.05 + 0.04 * Math.sin(i * 0.23 + wall * 1.3) * Math.sin(wall * 0.7 + i * 0.05));
  }

  // 响度 → 星球与星环内缘的半径包络；重音脉冲扩张；高光前明显收缩蓄力
  const squeeze = 1 - 0.24 * S.charge;
  const shape = (1 + 0.22 * S.pulse + 0.12 * S.impact) * squeeze;
  const planetR = PLANET_R * (0.9 + 0.16 * L) * shape;
  planetRNow = planetR;
  const ringR = PLANET_R * (1.32 + 0.3 * L) * (1 + 0.1 * S.pulse + 0.06 * S.impact) * squeeze;
  // arousal + climax → 涟漪外扩速度；蓄力时放慢，爆闪时冲出去
  const speed = PLANET_R * (0.9 + 1.2 * S.arousal + 0.9 * S.climax)
              * (1 - 0.5 * S.charge) * (1 + 1.4 * S.flash + 0.3 * S.impact);
  // 浪峰高度：主歌克制，副歌 / 爆闪拉高
  const liftHigh = 0.32 + 0.65 * S.climax + 0.45 * S.arousal + 0.55 * S.flash;
  const wHigh = Math.max(Math.min(1, Math.max(0, (S.climax - 0.22) / 0.58)), S.flash);
  const lift = PLANET_R * (0.28 + (liftHigh - 0.28) * wHigh + 0.18 * S.impact);

  planet.update(wall, planetR, ringSpec, scene.fog.density, S.impact, S.flash);
  rings.step(dt, {
    spectrum: ringSpec,
    baseR: ringR,
    lift,
    energy: Math.min(1.3, 0.25 + 0.5 * L + 0.35 * S.pulse + 0.25 * S.impact + 0.4 * S.flash),
    time: wall,
  });
  rings.update(dt, {
    speed, time: wall, planetR,
    brightness: Math.min(2.0, 0.8 + 0.35 * S.climax + 0.25 * S.charge + 0.75 * S.flash + 0.15 * S.impact),
    twist: 0.9 + 1.6 * S.arousal,
    scatter: PLANET_R * (0.04 + 0.06 * S.arousal + 0.35 * S.flash),   // 平时保持清晰纹路，高光时炸散
  });
  rings.material.uniforms.uFogDensity.value = scene.fog.density;
  shards.update(dt, 0, S.flash);
  shockwaves.update(dt, wall);
  dust.update(wall, scene.fog.density);
  ghosts.update(dt, wall, camera);
  cam.update(wall, dt, ORIGIN, PLANET_R);

  renderer.render(scene, camera);

  ui.tick(mt, audio.duration || (director.active ? director.ev.duration : 0), section, cam.shot,
          director.active ? director.lyricAt(mt) : null);
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// 调试/测试钩子（只读）：方便在控制台查看状态
window.__viz = { S, audio, director, cam, rings, planet, ghosts, shards, shockwaves, renderer };

requestAnimationFrame(frame);

// 启动器（index.html）在引擎就绪前收下的文件，现在接着处理
window.__vizReady = true;
ui.setSong('Choose a song to summon its ghost');
const pending = window.__pendingFiles || {};
if (pending.eventsFile) ui.h.onEvents(pending.eventsFile);
if (pending.audioFile) ui.h.onAudio(pending.audioFile);
