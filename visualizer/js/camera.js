// 动态相机状态机（所有机位都围绕星球中心，R = 星球半径）：
//   wide   — intro/outro 远景 3/4 俯侧拍，完整的星球 + 星环
//   orbit  — verse 中景环绕跟拍
//   sweep  — chorus 贴着环面低角度扫过浪峰
//   tunnel — 从星球正上方俯视环面（「黑洞 / 星环」视角，chorus 定时切入，bridge 也用它）
// 切换时在旧姿态与新机位之间做 ease 插值，再叠一层指数阻尼。

import * as THREE from 'three';
import { damp } from './audio.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

const SHOTS = {
  wide(t, R) {
    const phi = 0.9 + 0.25 * Math.sin(t * 0.03);
    const D = R * 8.5;
    return { pos: V(Math.cos(phi) * D, D * 0.36, Math.sin(phi) * D), look: V(0, -R * 0.2, 0), roll: 0.14, fov: 40 };
  },
  orbit(t, R) {
    const phi = t * 0.12;
    const D = R * 5.2;
    return { pos: V(Math.cos(phi) * D, R * (1.2 + 0.6 * Math.sin(t * 0.21)), Math.sin(phi) * D),
             look: V(0, 0, 0), roll: 0.06 * Math.sin(t * 0.15), fov: 50 };
  },
  sweep(t, R) {
    const phi = t * 0.2;
    const D = R * 3.9;
    return { pos: V(Math.cos(phi) * D, R * 0.3, Math.sin(phi) * D), look: V(0, R * 0.45, 0),
             roll: -0.1, fov: 64 };
  },
  tunnel(t, R) {
    // 不放在正上方（与 up 向量平行会翻转），略偏一点
    return { pos: V(Math.sin(t * 0.05) * R * 0.6, R * 7.5, Math.cos(t * 0.05) * R * 0.6 + R * 0.4),
             look: V(0, 0, 0), roll: 0, fov: 62 };
  },
};

const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

export class CameraDirector {
  constructor(camera) {
    this.camera = camera;
    this.shot = 'wide';
    this.from = null;
    this.blendT = 1;
    this.blendDur = 1;
    this.rel = { pos: V(20, 9, 18), look: V(0, 0, 0), roll: 0.14, fov: 40 };
    // 高光 / Drop 大爆发（impulse）：慢衰减
    this.kick = 0;       // FOV 弹跳
    this.shake = 0;      // 震动
    this.push = 0;       // 推镜（世界单位，R = 3 时）
    // 实时强重音（beatKick）：短促清脆、快衰减
    this.beatFov = 0;
    this.beatShake = 0;
    this.beatPush = 0;
    this._toCenter = new THREE.Vector3();
    this.resetAuto();
  }

  /** 换歌时重置自动模式（峰值需要重新学习，开头先停在远景）。 */
  resetAuto() {
    this._autoPeak = 0.35;
    this._cand = 'wide';
    this._candT = 0;
    this._holdT = 0;
    this._autoLevel = 'wide';
  }

  request(name, dur) {
    if (name === this.shot) return;
    this.from = { pos: this.rel.pos.clone(), look: this.rel.look.clone(), roll: this.rel.roll, fov: this.rel.fov };
    this.shot = name;
    this.blendT = 0;
    this.blendDur = dur;
  }

  /** events.json 模式：段落 → 机位。 */
  fromSection(section, t, bpm) {
    if (!section) return;
    const type = section.type;
    if (type === 'intro' || type === 'outro') return this.request('wide', 3.5);
    if (type === 'verse') return this.request('orbit', 3);
    if (type === 'bridge') return this.request('tunnel', 3);
    // chorus：16 拍一个循环，前 10 拍低角度扫射，后 6 拍切到俯视
    const beat = 60 / bpm;
    const local = (t - section.start) % (16 * beat);
    this.request(local < 10 * beat ? 'sweep' : 'tunnel', 2);
  }

  /** 无 JSON 模式：按实时能量相对水平自动切机位（带迟滞，至少停留 6 s）。 */
  fromEnergy(audio, t, dt) {
    const e = audio.energyShort;
    this._autoPeak = Math.max(e, this._autoPeak * Math.exp(-dt * 0.02), 0.35);
    const rel = e / this._autoPeak;
    const want = rel < 0.55 ? 'wide' : rel < 0.82 ? 'orbit' : 'high';
    this._holdT += dt;
    if (want !== this._cand) { this._cand = want; this._candT = 0; }
    this._candT += dt;
    if (want !== this._autoLevel && this._candT > 1.5 && this._holdT > 6) {
      this._autoLevel = want;
      this._holdT = 0;
    }
    if (this._autoLevel === 'high') this.request(Math.floor(t / 7) % 2 === 0 ? 'sweep' : 'tunnel', 2);
    else this.request(this._autoLevel, 3);
  }

  /** 强实时重音：FOV 小弹跳 + 轻微短震 + 镜头「咚」地微推再回弹。strength 0..1 */
  beatKick(strength) {
    this.beatFov = Math.max(this.beatFov, strength);
    this.beatShake = Math.max(this.beatShake, strength * 0.38);
    this.beatPush = Math.max(this.beatPush, strength * 0.5);
  }

  /** 高光 / Drop 大爆发：大 FOV 冲击 + 强震 + 强推镜。strength ~1..1.5 */
  impulse(strength) {
    this.kick = Math.max(this.kick, strength);
    this.shake = Math.max(this.shake, strength * 1.15);
    this.push = Math.max(this.push, strength * 1.6);
  }

  update(t, dt, center, R) {
    const target = SHOTS[this.shot](t, R);
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / this.blendDur);
      const k = ease(this.blendT);
      // 位置按球面插值（保持离星球的距离平滑变化），避免穿过星球
      const fromLen = this.from.pos.length(), toLen = target.pos.length();
      const dir = this.from.pos.clone().normalize().lerp(target.pos.clone().normalize(), k);
      if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0);
      target.pos.copy(dir.normalize().multiplyScalar(fromLen + (toLen - fromLen) * k));
      target.look.lerpVectors(this.from.look, target.look, k);
      target.roll = this.from.roll + (target.roll - this.from.roll) * k;
      target.fov = this.from.fov + (target.fov - this.from.fov) * k;
    }
    const a = damp(3, dt);
    this.rel.pos.lerp(target.pos, a);
    this.rel.look.lerp(target.look, a);
    this.rel.roll += (target.roll - this.rel.roll) * a;
    this.rel.fov += (target.fov - this.rel.fov) * a;

    this.kick *= Math.exp(-dt * 3.8);
    this.shake *= Math.exp(-dt * 5.5);
    this.push *= Math.exp(-dt * 4);
    this.beatFov *= Math.exp(-dt * 13);
    this.beatShake *= Math.exp(-dt * 11);
    this.beatPush *= Math.exp(-dt * 12);

    const cam = this.camera;
    cam.position.copy(center).add(this.rel.pos);
    // 推镜：沿相机 → 中心方向前移，留出星球 + 星环内缘的安全距离，不穿透
    const dist = this.rel.pos.length();
    const push = Math.min((this.push + this.beatPush) * (R / 3), Math.max(0, dist - R * 2.2));
    if (push > 1e-3 && dist > 1e-3) {
      this._toCenter.copy(this.rel.pos).multiplyScalar(-1 / dist);
      cam.position.addScaledVector(this._toCenter, push);
    }
    const shake = this.shake + this.beatShake;
    if (shake > 0.002) {
      cam.position.x += (Math.random() - 0.5) * shake * 0.5;
      cam.position.y += (Math.random() - 0.5) * shake * 0.5;
    }
    cam.up.set(0, 1, 0);
    cam.lookAt(center.x + this.rel.look.x, center.y + this.rel.look.y, center.z + this.rel.look.z);
    cam.rotateZ(this.rel.roll);
    const fov = this.rel.fov + this.kick * 15 + this.beatFov * 5.5;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
