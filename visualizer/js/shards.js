// 中层：几何碎片爆发。
// 三个 InstancedMesh（小方块 / 三角形 / 圆片），各自维护一个固定大小的实例池。
// 鼓点或高光时从最新圆环的外缘径向炸出，带 3D 自转与阻尼，亮度随寿命衰减到黑（加法混合下即消失）。

import * as THREE from 'three';
import { PTS } from './rings.js';

const POOL = 720;  // 每种形状的实例数（高光一次能炸 300+ 片）

export class Shards {
  constructor(scene) {
    const geos = [
      new THREE.PlaneGeometry(1, 1),          // 方块
      new THREE.CircleGeometry(0.62, 3),      // 三角形
      new THREE.CircleGeometry(0.5, 14),      // 圆片
    ];
    this.weights = [0.55, 0.3, 0.15];
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: true,
    });

    this.meshes = geos.map((g) => {
      const m = new THREE.InstancedMesh(g, this.material, POOL);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(POOL * 3), 3);
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      const zero = new THREE.Matrix4().makeScale(0, 0, 0);
      for (let i = 0; i < POOL; i++) m.setMatrixAt(i, zero);   // 初始全部隐藏
      scene.add(m);
      return m;
    });

    const N = POOL * 3;
    this.pos = new Float32Array(N * 3);
    this.vel = new Float32Array(N * 3);
    this.axis = new Float32Array(N * 3);
    this.ang = new Float32Array(N);
    this.spin = new Float32Array(N);
    this.size = new Float32Array(N);
    this.life = new Float32Array(N);   // 剩余寿命（秒）
    this.maxLife = new Float32Array(N);
    this.cursor = [0, 0, 0];
    this._flash = 0;   // 高潮爆闪 0..1：允许碎片过曝

    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._a = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._rim = new THREE.Vector3();
  }

  setTint(color) { this.material.color.copy(color); }

  _alloc() {
    const r = Math.random();
    const type = r < this.weights[0] ? 0 : r < this.weights[0] + this.weights[1] ? 1 : 2;
    const local = this.cursor[type];
    this.cursor[type] = (local + 1) % POOL;   // 池满时覆盖最旧的
    return type * POOL + local;
  }

  /**
   * 炸出 count 个碎片。发射角按频谱加权（浪峰处更多），速度与 strength 成正比。
   * rings: RingTrail，spectrum: 半圈频谱
   * boost: 0..1，重音 / 高光爆发用：飞得更快更远、碎片更大
   */
  burst(count, strength, rings, spectrum, scale, boost = 0) {
    const half = spectrum.length;
    for (let n = 0; n < count; n++) {
      // 拒绝采样：频谱越高的角度越容易被选中
      let j = 0;
      for (let tries = 0; tries < 6; tries++) {
        j = Math.floor(Math.random() * PTS);
        const k = j < half ? j : PTS - 1 - j;
        if (Math.random() < 0.25 + spectrum[k]) break;
      }
      rings.rimPoint(j, this._rim, this._dir);
      const i = this._alloc();
      const i3 = i * 3;
      const sp = (4 + Math.random() * 11) * (0.55 + strength + 0.8 * boost);
      this.pos[i3] = this._rim.x; this.pos[i3 + 1] = this._rim.y; this.pos[i3 + 2] = this._rim.z;
      this.vel[i3] = this._dir.x * sp + (Math.random() - 0.5) * 1.5;
      this.vel[i3 + 1] = this._dir.y * sp + (Math.random() - 0.5) * 1.5;
      this.vel[i3 + 2] = this._dir.z * sp + (Math.random() - 0.5) * 1.5;   // 径向 Z 分量：360° 炸开
      this._a.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      this.axis[i3] = this._a.x; this.axis[i3 + 1] = this._a.y; this.axis[i3 + 2] = this._a.z;
      this.ang[i] = Math.random() * Math.PI * 2;
      this.spin[i] = (2 + Math.random() * 8) * (Math.random() < 0.5 ? -1 : 1);
      this.size[i] = boost > 0
        ? (0.06 + Math.pow(Math.random(), 1.8) * 0.28) * scale * (1 + 0.65 * boost)
        : (0.05 + Math.pow(Math.random(), 2) * 0.2) * scale;
      this.maxLife[i] = this.life[i] = 1.0 + Math.random() * 1.5;
    }
  }

  /** flow: 圆环向深处推移的速度，碎片会被部分带走；flash: 高潮爆闪 0..1（碎片过曝发亮） */
  update(dt, flow, flash = 0) {
    this._flash = flash;
    const drag = Math.exp(-dt * 1.85);
    for (let type = 0; type < 3; type++) {
      const mesh = this.meshes[type];
      const cArr = mesh.instanceColor.array;
      for (let local = 0; local < POOL; local++) {
        const i = type * POOL + local, i3 = i * 3;
        if (this.life[i] <= 0) {
          if (this.maxLife[i] !== 0) {           // 刚死亡：缩成 0 后不再处理
            this.maxLife[i] = 0;
            this._m.makeScale(0, 0, 0);
            mesh.setMatrixAt(local, this._m);
            const c0 = local * 3;
            cArr[c0] = cArr[c0 + 1] = cArr[c0 + 2] = 0;
          }
          continue;
        }
        this.life[i] -= dt;
        this.vel[i3] *= drag; this.vel[i3 + 1] *= drag; this.vel[i3 + 2] *= drag;
        this.pos[i3] += this.vel[i3] * dt;
        this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
        this.pos[i3 + 2] += (this.vel[i3 + 2] - flow * 0.45) * dt;
        this.ang[i] += this.spin[i] * dt;

        const k = Math.max(0, this.life[i] / this.maxLife[i]);  // 1 → 0
        this._p.set(this.pos[i3], this.pos[i3 + 1], this.pos[i3 + 2]);
        this._a.set(this.axis[i3], this.axis[i3 + 1], this.axis[i3 + 2]);
        this._q.setFromAxisAngle(this._a, this.ang[i]);
        const sc = this.size[i] * (0.35 + 0.65 * k);
        this._s.set(sc, sc, sc);
        this._m.compose(this._p, this._q, this._s);
        mesh.setMatrixAt(local, this._m);
        const b = Math.pow(k, 1.2) * (1 + 0.8 * this._flash);
        const c3 = local * 3;
        cArr[c3] = cArr[c3 + 1] = cArr[c3 + 2] = b;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
  }
}
