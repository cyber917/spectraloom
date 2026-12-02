// 冲击波环：强重音 / 高光 / Drop 时，从魂球外缘瞬间扩散出一道锐利的光环。
// 8 个平面 Mesh 组成的小池子，每个用自己的 ShaderMaterial（加法混合，不写深度，
// 魂球会自然挡住背面那半圈）。不依赖任何后处理插件。

import * as THREE from 'three';

const POOL = 8;

const vertexShader = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = position.xy;   // PlaneGeometry(2, 2)：-1..1
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uR;       // 当前环半径（局部单位，0..1）
  uniform float uW;       // 环宽（局部单位）
  uniform float uAlpha;   // 强度 × 寿命衰减，可 > 1（过曝）
  uniform float uProg;    // 进度 0..1
  uniform float uTime;
  uniform float uSeed;
  varying vec2 vP;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    float d = length(vP);
    if (d > 1.0) discard;
    float x = d - uR;                                   // >0 环外，<0 环内
    // 锐利前沿：外侧陡降、内侧稍宽
    float front = x > 0.0 ? exp(-x * x / (uW * uW * 0.18)) : exp(-x * x / (uW * uW));
    // 内侧柔和拖尾
    float tail = x < 0.0 ? exp(x / (uW * 5.0)) * 0.32 : 0.0;
    // 边缘沿角度的噪点闪烁
    float ang = atan(vP.y, vP.x);
    float n = noise(vec2(ang * 9.0 + uSeed * 17.0, uTime * 7.0 + uSeed * 3.0));
    float flicker = 0.7 + 0.6 * n;
    float raw = (front * flicker + tail) * uAlpha;
    float a = min(1.0, raw);
    if (a < 0.003) discard;
    // 核心过曝发白：越亮、越早期越白
    vec3 col = mix(uColor, vec3(1.0), clamp(front * (raw - 0.35) * (1.0 - uProg * 0.6), 0.0, 0.85));
    gl_FragColor = vec4(col, a);
  }
`;

const easeOut = (t) => 1 - Math.pow(1 - t, 3);

export class Shockwaves {
  constructor(scene) {
    this.items = [];
    this.cursor = 0;
    const geo = new THREE.PlaneGeometry(2, 2);
    for (let i = 0; i < POOL; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader, fragmentShader,
        uniforms: {
          uColor: { value: new THREE.Color(1, 1, 1) },
          uR: { value: 0 },
          uW: { value: 0.02 },
          uAlpha: { value: 0 },
          uProg: { value: 0 },
          uTime: { value: 0 },
          uSeed: { value: Math.random() },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.items.push({ mesh, t: 1, dur: 0.5, startR: 1, maxR: 2, strength: 0, scale: 1, active: false });
    }
    this._qBase = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2); // 平面 → 环面（XZ）
    this._qTilt = new THREE.Quaternion();
    this._axis = new THREE.Vector3();
  }

  /**
   * 发射一道冲击波。
   * strength: 0..1.5；color: THREE.Color；startR / maxR: 世界单位半径；
   * tilt: 绕随机水平轴倾斜的弧度；delay: 延迟秒数（连续发射用）
   */
  trigger(strength, color, startR, maxR, tilt = 0, delay = 0) {
    // 优先找空闲的，否则覆盖最旧的
    let it = this.items.find((x) => !x.active);
    if (!it) {
      it = this.items[this.cursor];
      this.cursor = (this.cursor + 1) % POOL;
    }
    it.active = true;
    it.dur = 0.38 + Math.random() * 0.27;
    it.t = -delay / it.dur;
    it.startR = startR;
    it.maxR = maxR;
    it.strength = strength;
    it.scale = maxR * 1.12;   // 给环宽留余量
    const m = it.mesh;
    m.scale.setScalar(it.scale);
    const th = Math.random() * Math.PI * 2;
    this._axis.set(Math.cos(th), 0, Math.sin(th));
    this._qTilt.setFromAxisAngle(this._axis, tilt);
    m.quaternion.copy(this._qTilt).multiply(this._qBase);
    const u = m.material.uniforms;
    u.uColor.value.copy(color);
    u.uSeed.value = Math.random();
    m.visible = false;
  }

  update(dt, time) {
    for (const it of this.items) {
      if (!it.active) continue;
      it.t += dt / it.dur;
      const m = it.mesh;
      if (it.t >= 1) { it.active = false; m.visible = false; continue; }
      if (it.t < 0) { m.visible = false; continue; }
      const p = it.t;
      const r = it.startR + (it.maxR - it.startR) * easeOut(p);
      const worldW = it.maxR * (0.012 + 0.01 * it.strength) * (1 + 1.2 * p);   // 越往外越宽、越淡
      const u = m.material.uniforms;
      u.uR.value = r / it.scale;
      u.uW.value = worldW / it.scale;
      u.uAlpha.value = (0.55 + 0.75 * it.strength) * Math.pow(1 - p, 1.8);
      u.uProg.value = p;
      u.uTime.value = time;
      m.visible = true;
    }
  }
}
