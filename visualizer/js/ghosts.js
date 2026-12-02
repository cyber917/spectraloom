// 幽灵精灵：用 Canvas 画一个简易幽灵（圆头、波浪下摆、两个黑眼睛、一个小嘴），生成 sprite 贴图，不用外部素材。
// 12 只半透明幽灵绕着魂球缓慢上飘、左右晃；鼓点/高光时（由 main.js 现有的 onBeat / onHighlight 调用）放大变亮。

import * as THREE from 'three';

const COUNT = 12;
const Y_BOTTOM = -8, Y_TOP = 10;

function makeGhostTexture() {
  const W = 128, H = 160;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  // 身体：上半圆头 + 两侧直线 + 底部 4 个向下的圆弧下摆
  const L = 22, R = 106, cx = 64, headY = 62, bottom = 128, n = 4, w = (R - L) / n;
  g.beginPath();
  g.moveTo(L, headY);
  g.arc(cx, headY, (R - L) / 2, Math.PI, 0);
  g.lineTo(R, bottom);
  for (let i = 0; i < n; i++) {
    const x0 = R - i * w;
    g.quadraticCurveTo(x0 - w / 2, bottom + 20, x0 - w, bottom);
  }
  g.closePath();

  const grad = g.createLinearGradient(0, 20, 0, bottom + 20);
  grad.addColorStop(0, 'rgba(240, 252, 246, 0.98)');
  grad.addColorStop(0.6, 'rgba(226, 246, 236, 0.85)');
  grad.addColorStop(1, 'rgba(200, 240, 220, 0.35)');
  g.shadowColor = 'rgba(124, 255, 178, 0.95)';  // 幽绿外发光
  g.shadowBlur = 16;
  g.fillStyle = grad;
  g.fill();

  // 眼睛和嘴
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(4, 10, 8, 0.95)';
  g.beginPath(); g.ellipse(49, 64, 7.5, 11, 0, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.ellipse(79, 64, 7.5, 11, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(4, 10, 8, 0.8)';
  g.beginPath(); g.ellipse(64, 92, 6, 8, 0, 0, Math.PI * 2); g.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Ghosts {
  constructor(scene, color) {
    this.tex = makeGhostTexture();
    this.pulse = 0;
    this.items = [];
    for (let i = 0; i < COUNT; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.tex, color: color.clone(), transparent: true, opacity: 0.6,
        depthWrite: false, fog: true,
      });
      const sp = new THREE.Sprite(mat);
      scene.add(sp);
      const item = {
        sprite: sp,
        size: 1.6 + Math.random() * 1.1,
        rise: 0.35 + Math.random() * 0.35,     // 上飘速度（单位/秒）
        swayAmp: 0.8 + Math.random() * 1.0,
        swayFreq: 0.4 + Math.random() * 0.4,
        phase: Math.random() * Math.PI * 2,
        react: 0.6 + Math.random() * 0.5,      // 对节拍的敏感度
        base: 0.32 + Math.random() * 0.18,     // 基础不透明度（半透明）
        angle: 0, radius: 0, y: 0,
      };
      this._respawn(item, Y_BOTTOM + (i / COUNT) * (Y_TOP - Y_BOTTOM));  // 开场时上下错开
      this.items.push(item);
    }
    this._camLocal = new THREE.Vector3();
  }

  _respawn(item, y) {
    item.angle = Math.random() * Math.PI * 2;
    item.radius = 7 + Math.random() * 10;
    item.y = y;
  }

  /** 节拍/高光：放大变亮（strength ~0.5..1.6） */
  beat(strength) { this.pulse = Math.max(this.pulse, strength); }

  setColor(color) { for (const it of this.items) it.sprite.material.color.copy(color); }

  update(dt, time, camera) {
    this.pulse *= Math.exp(-dt * 4);
    for (const it of this.items) {
      it.y += it.rise * dt;
      it.angle += dt * 0.04;                      // 绕魂球极慢地游荡
      if (it.y > Y_TOP) this._respawn(it, Y_BOTTOM);
      const sway = Math.sin(time * it.swayFreq + it.phase) * it.swayAmp;
      const ca = Math.cos(it.angle), sa = Math.sin(it.angle);
      const sp = it.sprite;
      // 沿切向左右晃
      sp.position.set(ca * it.radius - sa * sway, it.y, sa * it.radius + ca * sway);

      const k = this.pulse * it.react;
      const s = it.size * (1 + 0.28 * k);
      sp.scale.set(s, s * 1.25, 1);
      sp.material.rotation = Math.sin(time * it.swayFreq * 1.3 + it.phase) * 0.18;

      // 上下两端淡入淡出；离镜头太近时也淡掉，避免糊脸
      const t = (it.y - Y_BOTTOM) / (Y_TOP - Y_BOTTOM);
      const edge = Math.min(1, t / 0.15, (1 - t) / 0.15);
      const near = Math.min(1, Math.max(0, (sp.position.distanceTo(camera.position) - 6) / 6));
      sp.material.opacity = Math.min(0.95, it.base * (1 + 0.8 * k)) * Math.max(0, edge) * near;
    }
  }
}
