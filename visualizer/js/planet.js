// 魂球 / 月亮：Fibonacci 球面上均匀分布的惨白微粒，按频谱轻轻起伏。
// 里面是一颗惨白的实心球（挡住背面的点，自身带柔和明暗），外面一层幽绿 + 惨白的外发光 sprite。

import * as THREE from 'three';

const COUNT = 14000;

const vertexShader = /* glsl */ `
  attribute float aSeed;
  uniform sampler2D uSpec;   // 半圈频谱 0..1，宽 HALF 高 1
  uniform float uRadius;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uFogDensity;
  uniform vec3 uLight;
  uniform float uImpact;     // 重音 / 高潮瞬态 0..1.5：球面震荡
  varying float vAlpha;

  void main() {
    vec3 n = normalize(position);
    // 自转
    float c = cos(uTime * 0.08), s = sin(uTime * 0.08);
    n = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);

    float lat = asin(clamp(n.y, -1.0, 1.0));
    float lon = atan(n.z, n.x);
    // 赤道 = 低频，两极 = 高频；经度方向加一点扰动让条纹不那么规整
    float band = abs(lat) / 1.5708;
    band = clamp(band + 0.035 * sin(lon * 3.0 + uTime * 0.4 + lat * 6.0), 0.0, 1.0);
    float spec = texture2D(uSpec, vec2(band * 0.98 + 0.01, 0.5)).r;

    // 重音瞬间起伏幅度放大，叠一圈快速游走的波纹，表面有明显震荡感
    float quake = 1.0 + 0.45 * uImpact * sin(lon * 5.0 + lat * 9.0 - uTime * 22.0);
    float r = uRadius * (1.0 + (0.035 + 0.14 * uImpact) * (0.4 + spec) * quake
                         + 0.005 * sin(lon * 7.0 + lat * 11.0 + uTime));
    vec3 p = n * r;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = -mv.z;
    gl_PointSize = (1.1 + 0.9 * spec) * (1.0 + 0.55 * uImpact) * clamp(22.0 / depth, 0.6, 1.8) * uPixelRatio;

    vec3 vn = normalize(normalMatrix * n);
    float rim = pow(1.0 - clamp(abs(vn.z), 0.0, 1.0), 2.5);          // 轮廓光
    float day = smoothstep(-0.7, 0.7, dot(n, uLight));               // 很柔的明暗，像月面
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * depth * depth);
    vAlpha = (0.22 + 0.4 * day + 0.9 * rim + 0.18 * spec + 0.25 * uImpact)
           * (0.6 + 0.4 * aSeed) * (1.0 - fog);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uTint;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uTint, vAlpha * smoothstep(0.5, 0.1, d));
  }
`;

export class Planet {
  constructor(scene, pixelRatio, light, half, bg) {
    const pos = new Float32Array(COUNT * 3);
    const seed = new Float32Array(COUNT);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < COUNT; i++) {
      const y = 1 - (2 * (i + 0.5)) / COUNT;
      const rr = Math.sqrt(1 - y * y);
      const th = golden * i;
      pos[i * 3] = Math.cos(th) * rr;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = Math.sin(th) * rr;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));

    this.specData = new Float32Array(half * 4);
    this.specTex = new THREE.DataTexture(this.specData, half, 1, THREE.RGBAFormat, THREE.FloatType);
    this.specTex.magFilter = this.specTex.minFilter = THREE.LinearFilter;
    this.specTex.needsUpdate = true;

    this.material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader,
      uniforms: {
        uSpec: { value: this.specTex },
        uRadius: { value: 3 },
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uFogDensity: { value: 0.02 },
        uLight: { value: light.clone().normalize() },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uImpact: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;

    // 实心魂球：惨白、带柔和明暗，同时挡住背面的点和球后方的环
    this.coreMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uLight: { value: light.clone().normalize() },
        uFogDensity: { value: 0.02 },
        uBg: { value: new THREE.Color(bg) },
        uLit: { value: new THREE.Color('#EAF6F0').multiplyScalar(0.9) },
        uShade: { value: new THREE.Color('#7CFFB2').multiplyScalar(0.22) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vN; varying vec3 vViewN; varying float vDepth;
        void main() {
          vN = normalize(normal);
          vViewN = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uLight; uniform float uFogDensity; uniform vec3 uBg; uniform vec3 uLit; uniform vec3 uShade;
        varying vec3 vN; varying vec3 vViewN; varying float vDepth;
        void main() {
          float lit = smoothstep(-0.5, 0.9, dot(vN, uLight));
          float limb = pow(clamp(vViewN.z, 0.0, 1.0), 0.6);       // 边缘略暗，中间亮，球感
          vec3 c = mix(uShade, uLit, lit) * (0.7 + 0.3 * limb);
          float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDepth * vDepth);
          gl_FragColor = vec4(mix(c, uBg, fog * 0.35), 1.0);      // 月亮在雾里依然发亮
        }`,
    });
    this.core = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 40), this.coreMaterial);
    this.core.renderOrder = -1;

    // 外发光：径向渐变贴图，加法混合，挂在球心，挡板会遮住中间只留外圈光晕
    const gc = document.createElement('canvas');
    gc.width = gc.height = 256;
    const g = gc.getContext('2d');
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgba(234, 246, 240, 1)');
    grad.addColorStop(0.36, 'rgba(234, 246, 240, 0.55)');
    grad.addColorStop(0.5, 'rgba(124, 255, 178, 0.22)');
    grad.addColorStop(0.75, 'rgba(124, 255, 178, 0.06)');
    grad.addColorStop(1, 'rgba(124, 255, 178, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    const glowTex = new THREE.CanvasTexture(gc);
    glowTex.colorSpace = THREE.SRGBColorSpace;
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, transparent: true, opacity: 0.7, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false,
    }));
    this.glow.renderOrder = -2;

    scene.add(this.glow);
    scene.add(this.core);
    scene.add(this.points);
  }

  /** impact: 重音瞬态 0..1.5；flash: 高潮爆闪 0..1 */
  update(time, radius, spectrum, fogDensity, impact = 0, flash = 0) {
    const d = this.specData;
    for (let i = 0; i < spectrum.length; i++) d[i * 4] = spectrum[i];
    this.specTex.needsUpdate = true;
    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uRadius.value = radius;
    u.uFogDensity.value = fogDensity;
    u.uImpact.value = Math.min(1.5, impact);
    this.core.scale.setScalar(radius * 0.97);
    this.coreMaterial.uniforms.uFogDensity.value = fogDensity;
    // 外发光随整体频谱能量呼吸；重音和高潮瞬间外圈炸出一圈惨白 / 幽绿辉光
    let e = 0;
    for (let i = 0; i < spectrum.length; i++) e += spectrum[i];
    e /= spectrum.length;
    this.glow.scale.setScalar(radius * (3.4 + 0.9 * e + 1.4 * impact + 2.6 * flash));
    this.glow.material.opacity = Math.min(1.0, 0.5 + 0.35 * e + 0.45 * impact + 0.55 * flash);
  }
}
