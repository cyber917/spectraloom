// 星环：环形历史队列（Ring Buffer）。
// 每 1/60 s 在星球赤道外侧生成一个由 PTS 个微粒组成的频谱圆环，
// 旧圆环在环面（XZ 平面）内向外扩散、差速扭转、逐渐变暗散开，像土星环上一圈圈声波涟漪。
//
// 性能做法：
//  - 每个点的角度 / 所属槽位 / 随机种子是静态 attribute，只上传一次；
//  - 新圆环诞生时只更新它那 PTS 个点的频谱值（addUpdateRange 局部上传）；
//  - 每个圆环的半径、亮度、旋转写进一张 RINGS×2 的浮点纹理，顶点着色器按槽位读取。

import * as THREE from 'three';

export const RINGS = 170;
export const PTS = 220;
export const HALF = PTS / 2;
export const SPAWN_HZ = 60;

const vertexShader = /* glsl */ `
  attribute float aAngle;
  attribute float aWave;   // 诞生时这个角度上的频谱值 0..1
  attribute float aSlot;
  attribute float aSeed;
  uniform sampler2D uRingTex;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uTime;
  uniform float uFogDensity;
  uniform float uTwist;     // 外圈相对内圈多转的角度（差速自转，形成旋臂）
  uniform float uScatter;   // 外圈飘散程度
  uniform float uPlanetR;
  uniform vec3 uLight;      // 太阳方向（用来算星球在环上的阴影）
  varying float vAlpha;

  void main() {
    vec4 r0 = texelFetch(uRingTex, ivec2(int(aSlot), 0), 0); // dist, alpha, size, rot
    vec4 r1 = texelFetch(uRingTex, ivec2(int(aSlot), 1), 0); // lift, age, -, -
    float age = r1.y;
    float j1 = fract(aSeed * 13.71) - 0.5;
    float j2 = fract(aSeed * 7.13) * 2.0 - 1.0;

    float a = aAngle + r0.w + age * uTwist;
    // 浪峰：频谱越强，这个角度的点越往外推、上下越厚
    float dist = r0.x * (1.0 + 0.006 * j1) + aWave * r1.x * 0.6;
    float y = j2 * (0.004 * r0.x + aWave * r1.x * 0.35);
    vec3 p = vec3(cos(a) * dist, y, sin(a) * dist);

    // 外圈慢慢散成星尘
    float sc = pow(age, 1.6) * uScatter;
    p += vec3(sin(aSeed * 91.7 + uTime * 0.31), cos(aSeed * 53.1 + uTime * 0.23) * 0.2,
              sin(aSeed * 27.3 - uTime * 0.19)) * sc;

    // 星球投在环上的阴影
    float along = dot(p, uLight);
    float perp = length(p - along * uLight);
    float shadow = along < 0.0 ? mix(0.18, 1.0, smoothstep(uPlanetR * 0.92, uPlanetR * 1.08, perp)) : 1.0;

    float rn = r0.x / uPlanetR;
    float bands = 0.55 + 0.45 * sin(rn * 9.0) * sin(rn * 3.1 + 1.0);
    bands *= 1.0 - 0.8 * smoothstep(0.08, 0.0, abs(rn - 2.35));   // 一条细暗缝
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = -mv.z;
    float att = clamp(22.0 / max(depth, 0.1), 0.6, 1.8);
    // 过曝能量（r0.y > 1）时点略微放大，配合片元里的发白做「燃起来」的质感
    gl_PointSize = uSize * r0.z * att * uPixelRatio * (1.0 + 0.22 * max(0.0, r0.y - 1.0));

    float fog = 1.0 - exp(-uFogDensity * uFogDensity * depth * depth); // 与 FogExp2 同公式
    float twinkle = 0.85 + 0.15 * sin(uTime * 2.3 + aSeed * 61.0);
    vAlpha = r0.y * (1.0 - fog) * twinkle * shadow * bands * (0.55 + 0.45 * fract(aSeed * 3.7));
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uTint;
  uniform float uOpacity;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5 || vAlpha < 0.003) discard;
    // vAlpha 可超过 1（过曝能量）：颜色向惨白混合，不用 Bloom 也有爆闪感
    vec3 col = mix(uTint, vec3(1.0), clamp((vAlpha - 0.85) * 0.7, 0.0, 0.85));
    gl_FragColor = vec4(col, min(1.0, uOpacity * vAlpha) * smoothstep(0.5, 0.1, d));
  }
`;

export class RingTrail {
  constructor(scene, pixelRatio, light) {
    const n = RINGS * PTS;
    const angle = new Float32Array(n);
    const slot = new Float32Array(n);
    const seed = new Float32Array(n);
    this.wave = new Float32Array(n);
    for (let r = 0; r < RINGS; r++) {
      for (let j = 0; j < PTS; j++) {
        const i = r * PTS + j;
        angle[i] = (j / PTS) * Math.PI * 2 + (Math.random() - 0.5) * 0.02;
        slot[i] = r;
        seed[i] = Math.random();
      }
    }
    this.angles = angle;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); // 占位
    geo.setAttribute('aAngle', new THREE.BufferAttribute(angle, 1));
    geo.setAttribute('aSlot', new THREE.BufferAttribute(slot, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.waveAttr = new THREE.BufferAttribute(this.wave, 1);
    this.waveAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aWave', this.waveAttr);

    this.texData = new Float32Array(RINGS * 2 * 4);
    this.tex = new THREE.DataTexture(this.texData, RINGS, 2, THREE.RGBAFormat, THREE.FloatType);
    this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;

    this.material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        uRingTex: { value: this.tex },
        uSize: { value: 1.5 },
        uPixelRatio: { value: pixelRatio },
        uTime: { value: 0 },
        uFogDensity: { value: 0.02 },
        uTwist: { value: 1.5 },
        uScatter: { value: 1.0 },
        uPlanetR: { value: 3 },
        uLight: { value: light.clone().normalize() },
        uTint: { value: new THREE.Color('#7CFFB2') },
        uOpacity: { value: 1.0 },   // 招魂圈：幽绿细光环
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);

    this.dist = new Float32Array(RINGS);
    this.lift = new Float32Array(RINGS);
    this.energy = new Float32Array(RINGS);
    this.rot = new Float32Array(RINGS);
    this.alive = new Uint8Array(RINGS);
    this.head = 0;
    this._acc = 0;
    this._ring = new Float32Array(PTS);
    this._tmp = new Float32Array(PTS);
  }

  setPixelRatio(pr) { this.material.uniforms.uPixelRatio.value = pr; }

  /** 按固定 60Hz 生成新圆环。p: { spectrum, baseR, lift, energy, time } */
  step(dt, p) {
    this._acc += dt;
    let spawned = 0;
    while (this._acc >= 1 / SPAWN_HZ && spawned < 4) {
      this._acc -= 1 / SPAWN_HZ;
      this._spawn(p);
      spawned++;
    }
    if (this._acc > 1 / SPAWN_HZ) this._acc = 0; // 卡顿后不追帧
  }

  _spawn(p) {
    const s = this.head;
    const ring = this._ring, tmp = this._tmp;
    // 频谱镜像：0..π 为低→高频，π..2π 对称回来
    for (let j = 0; j < PTS; j++) ring[j] = p.spectrum[j < HALF ? j : PTS - 1 - j];
    // 两次环形 3-tap 模糊：浪峰圆润，没有锯齿
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < PTS; j++) {
        tmp[j] = 0.25 * ring[(j + PTS - 1) % PTS] + 0.5 * ring[j] + 0.25 * ring[(j + 1) % PTS];
      }
      ring.set(tmp);
    }
    this.wave.set(ring, s * PTS);
    this.waveAttr.clearUpdateRanges();
    this.waveAttr.addUpdateRange(s * PTS, PTS);
    this.waveAttr.needsUpdate = true;

    this.dist[s] = p.baseR;
    this.lift[s] = p.lift;
    this.energy[s] = p.energy;
    this.rot[s] = -Math.PI / 2 + p.time * 0.35;   // 新圆环的起始角度随时间转动
    this.alive[s] = 1;
    this.head = (s + 1) % RINGS;
  }

  /** 让所有圆环向外扩散并刷新纹理。p: { speed, time, brightness, twist, scatter, planetR } */
  update(dt, p) {
    const u = this.material.uniforms;
    u.uTwist.value = p.twist;
    u.uScatter.value = p.scatter;
    u.uPlanetR.value = p.planetR;
    u.uTime.value = p.time;
    const d = this.texData;
    for (let k = 0; k < RINGS; k++) {
      const s = (this.head - 1 - k + RINGS * 2) % RINGS;
      const i0 = s * 4, i1 = (RINGS + s) * 4;
      if (!this.alive[s]) { d[i0 + 1] = 0; continue; }
      const a = k / RINGS;
      if (k > 0) this.dist[s] += p.speed * dt * (1 - 0.45 * a);   // 越外圈越慢
      const fade = Math.pow(1 - a, 1.3);
      const edge = Math.exp(-k / 3);                                 // 内缘那一圈最亮
      d[i0] = this.dist[s];
      d[i0 + 1] = Math.min(2.2, fade * (0.35 + 0.65 * this.energy[s]) * p.brightness + edge * 0.5);   // > 1 = 过曝
      const hot = Math.max(0, this.energy[s] - 0.7);                                                   // 高能量时点更大
      d[i0 + 2] = 1 + edge * (1.2 + 0.6 * Math.max(0, p.brightness - 1)) + this.energy[s] * 0.3 + hot * 0.5;
      d[i0 + 3] = this.rot[s];
      d[i1] = this.lift[s] * (0.35 + 0.65 * (1 - a));
      d[i1 + 1] = a;
    }
    this.tex.needsUpdate = true;
  }

  /** 最新圆环第 j 个点的位置与外法线（给几何碎片当发射点）。 */
  rimPoint(j, outPos, outDir) {
    const s = (this.head - 1 + RINGS) % RINGS;
    const a = this.angles[s * PTS + j] + this.rot[s];
    const r = this.dist[s] + this.wave[s * PTS + j] * this.lift[s] * 0.55;
    outDir.set(Math.cos(a), (Math.random() - 0.5) * 0.5, Math.sin(a)).normalize();
    outPos.set(Math.cos(a) * r, (Math.random() - 0.5) * this.wave[s * PTS + j] * this.lift[s], Math.sin(a) * r);
  }
}
