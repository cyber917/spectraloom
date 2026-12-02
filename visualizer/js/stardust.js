// 背景层：游荡的魂火。稀疏的幽绿 / 冷紫 / 惨白小光点在雾里慢慢飘、忽明忽暗，给镜头运动提供纵深。
// 漂移完全在顶点着色器里按时间计算，CPU 每帧只改一个 uniform。

import * as THREE from 'three';

const COUNT = 1100;
const Y_MIN = -24, Y_RANGE = 56;   // 魂火在这段高度里循环上飘

const vertexShader = /* glsl */ `
  attribute float aSeed;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uFogDensity;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec3 p = position;
    float c = cos(uTime * 0.004), s = sin(uTime * 0.004);   // 整体极慢地绕场景游荡
    p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
    // 各自慢慢绕小圈 + 极慢上飘（到顶后从底部重新出现）
    p.x += sin(uTime * 0.035 + aSeed * 40.0) * 2.4;
    p.z += cos(uTime * 0.03 + aSeed * 31.0) * 2.4;
    p.y = mod(p.y - ${Y_MIN.toFixed(1)} + uTime * (0.15 + 0.25 * aSeed), ${Y_RANGE.toFixed(1)}) + ${Y_MIN.toFixed(1)};
    float edge = smoothstep(0.0, 6.0, p.y - ${Y_MIN.toFixed(1)}) * smoothstep(0.0, 6.0, ${(Y_MIN + Y_RANGE).toFixed(1)} - p.y);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = -mv.z;
    gl_PointSize = (1.6 + aSeed * 3.2) * clamp(30.0 / depth, 0.5, 1.6) * uPixelRatio;
    // 魂火用比主场景弱一些的雾，否则远处的会全部消失
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * 0.25 * depth * depth);
    // 像火苗一样不规则地闪：两个频率叠加
    float flick = 0.45 + 0.35 * sin(uTime * (0.7 + aSeed * 1.3) + aSeed * 80.0)
                       + 0.2 * sin(uTime * (2.1 + aSeed * 2.0) + aSeed * 17.0);
    vAlpha = (0.18 + 0.4 * aSeed) * max(flick, 0.0) * (1.0 - fog) * edge;
    vColor = aColor;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uTint;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vColor * uTint, vAlpha * core * core);   // 柔和的光晕点
  }
`;

export class Stardust {
  constructor(scene, pixelRatio) {
    const pos = new Float32Array(COUNT * 3);
    const seed = new Float32Array(COUNT);
    const col = new Float32Array(COUNT * 3);
    const palette = [
      [new THREE.Color('#7CFFB2'), 0.62],   // 幽绿
      [new THREE.Color('#A78BFA'), 0.26],   // 冷紫
      [new THREE.Color('#EAF6F0'), 0.12],   // 惨白
    ];
    for (let i = 0; i < COUNT; i++) {
      // 魂球周围留空，魂火分布在水平半径 20~95 的范围里
      const r = 20 + Math.pow(Math.random(), 0.9) * 75;
      const a = Math.random() * Math.PI * 2;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = Y_MIN + Math.random() * Y_RANGE;
      pos[i * 3 + 2] = Math.sin(a) * r;
      seed[i] = Math.random();
      let pick = Math.random(), k = 0;
      while (k < palette.length - 1 && pick > palette[k][1]) { pick -= palette[k][1]; k++; }
      const c = palette[k][0];
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    this.material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uFogDensity: { value: 0.02 },
        uTint: { value: new THREE.Color(1, 1, 1) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  setPixelRatio(pr) { this.material.uniforms.uPixelRatio.value = pr; }

  update(time, fogDensity) {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uFogDensity.value = fogDensity;
  }
}
