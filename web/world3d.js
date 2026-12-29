// Pure Full-3D Polygon Underwater World Engine for Local Waters v4.1.0 (kelp / 昆布森).
// Replaces the 2D backdrop photo with a unified Euclidean 3D world sharing the exact same
// camera frustum, off-axis multi-monitor projection, hardware Z-buffer, directional 2048px
// 3D shadow map, Beer-Lambert volumetric water column, and live caustics with BODY_VS/BODY_FS.
(() => {
  "use strict";

  const TAU = Math.PI * 2;
  const FOCAL = 1800.0;
  const X0 = 2200.0;
  const Y0 = 820.0;
  const Y_SURF = -240.0;
  const NEAR3D = 600.0;
  const FAR3D = 9500.0;
  const SHADOW_SIZE = 2048;
  const MAX_SWIMMERS = 24;

  const Z_A = (FAR3D + NEAR3D) / (FAR3D - NEAR3D);
  const Z_B = (-2.0 * FAR3D * NEAR3D) / (FAR3D - NEAR3D);

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const smoothstep = (a, b, x) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
  const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const depthScale = z => lerp(0.34, 1.28, clamp((z - 0.18) / 0.87, 0, 1));
  const metricD = z => FOCAL / Math.max(0.22, lerp(0.34, 1.28, clamp((z - 0.18) / 0.87, -0.10, 1.12)));

  // Convert simulation (worldX, worldY, z) -> unified 3D metric (X right, Y down, D away).
  function simToMetric(wx, wy, z) {
    const d = metricD(z);
    const k = d / FOCAL;
    return [X0 + (wx - X0) * k, Y0 + (wy - Y0) * k, d];
  }

  // Exact analytical + multi-octave 3D seabed heightfield shared with C++ kKelpGround.
  // canyonX0..canyonX1 tracks picard's live horizontal placement (works under cycle_order!).
  function terrainMetricY(X, D, canyonX0, canyonX1) {
    const k = FOCAL / Math.max(1200, D);
    const projX = X0 + (X - X0) * k;
    let y = 1365.0 + 0.140 * (D - 1468.0);
    // Subtle submarine canyon drop inside picard's tall vertical viewport so floor fills y=1920 cleanly.
    const inC = smoothstep(canyonX0 - 220, canyonX0 + 180, projX) * (1.0 - smoothstep(canyonX1 - 180, canyonX1 + 220, projX));
    y += 335.0 * inC * Math.exp(-Math.max(0, D - 1468.0) / 2300.0);
    // Natural rocky reef ridges & sandy valleys (multi-octave deterministic waves).
    const r1 = Math.sin(X * 0.00145 + D * 0.00110) * Math.cos(X * 0.00092 - D * 0.00135);
    const r2 = Math.sin(X * 0.00340 - D * 0.00290 + 1.4) * Math.cos(X * 0.00260 + D * 0.00220 - 0.7);
    const r3 = Math.sin(X * 0.00790 + D * 0.00680 + 2.3);
    // Keep foreground sandy channel gently open while flanking reefs rise dramatically.
    const ridgeMask = 0.55 + 0.45 * smoothstep(2100, 4800, D);
    const flankRise = smoothstep(1750, 2900, Math.abs(projX - X0)) * smoothstep(1500, 3800, D);
    y -= (r1 * 135.0 + r2 * 64.0 + r3 * 22.0) * ridgeMask + flankRise * 420.0;
    // Far sloping amphitheater wall rising slightly so seabed closes into emerald depth fog cleanly.
    y -= smoothstep(5200, 8200, D) * 145.0;
    // Clamp below upper kelp canopy
    return Math.max(820.0, y);
  }

  // Sun direction pointing toward sun in (X right, Y down, D away) metric space.
  const SUN_DIR = (() => {
    const x = -0.22, y = -0.90, z = -0.38;
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  })();

  // Vector helpers for orthographic light view-projection matrix.
  const norm3 = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // Builds column-major orthographic matrix mapping P -> clip xyz in [-1, 1], with -1 nearest sun.
  function makeLightVP(center, halfX, halfY, halfZ) {
    const fwd = [-SUN_DIR[0], -SUN_DIR[1], -SUN_DIR[2]]; // along sun rays (increasing = deeper in shadow)
    const right = norm3(cross3(fwd, [0, 0, 1]));
    const up = cross3(right, fwd);
    const tx = -dot3(right, center) / halfX;
    const ty = -dot3(up, center) / halfY;
    const tz = -dot3(fwd, center) / halfZ;
    return new Float32Array([
      right[0] / halfX, up[0] / halfY, fwd[0] / halfZ, 0,
      right[1] / halfX, up[1] / halfY, fwd[1] / halfZ, 0,
      right[2] / halfX, up[2] / halfY, fwd[2] / halfZ, 0,
      tx, ty, tz, 1,
    ]);
  }

  // Split vertex-safe projection (PROJECT_GLSL) from fragment optics calling lin() (WATER_OPTICS_GLSL).
  const PROJECT_GLSL = `
    const float FOCAL3D = ${FOCAL.toFixed(1)};
    const float X0_3D = ${X0.toFixed(1)};
    const float Y0_3D = ${Y0.toFixed(1)};
    const float Y_SURF_3D = ${Y_SURF.toFixed(1)};
    const float NEAR3D = ${NEAR3D.toFixed(1)};
    const float FAR3D = ${FAR3D.toFixed(1)};
    const float Z_A = ((FAR3D + NEAR3D) / (FAR3D - NEAR3D));
    const float Z_B = ((-2.0 * FAR3D * NEAR3D) / (FAR3D - NEAR3D));
    uniform vec3 uCam3D;
    vec4 project3D(vec3 P, vec4 view, out vec2 wScreen, out float dZ) {
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 rel = P - eye;
      dZ = max(NEAR3D + 20.0, rel.z);
      wScreen = vec2(eye.x, eye.y) + rel.xy * (FOCAL3D / dZ);
      vec2 c = (wScreen - view.xy) / view.zw;
      return vec4((c.x * 2.0 - 1.0) * dZ, (1.0 - c.y * 2.0) * dZ, Z_A * dZ + Z_B, dZ);
    }
  `;

  const WATER_OPTICS_GLSL = `
    const float FOCAL3D = ${FOCAL.toFixed(1)};
    const float X0_3D = ${X0.toFixed(1)};
    const float Y0_3D = ${Y0.toFixed(1)};
    const float Y_SURF_3D = ${Y_SURF.toFixed(1)};
    uniform vec3 uCam3D;
    vec3 water3D(vec3 P, vec3 scatter, vec3 sun, vec3 ambient) {
      float depthBelow = clamp((P.y - Y_SURF_3D) / 2100.0, 0.0, 1.0);
      vec3 deep = lin(scatter) * vec3(0.42, 0.62, 0.68);
      vec3 shallow = lin(scatter) * 1.65 + lin(sun) * 0.08 + lin(ambient) * 0.09;
      return mix(shallow, deep, pow(depthBelow, 0.72));
    }
    vec3 submerge3D(vec3 c, vec3 P, vec3 scatter, vec3 sun, vec3 ambient, float murk) {
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      float dist = length(P - eye);
      float far = clamp((dist - 1420.0) / 5100.0, 0.0, 1.0);
      vec3 wCol = water3D(P, scatter, sun, ambient);
      float m = mix(murk, 1.0, 0.30);
      float path = (0.04 + far * 2.25) * m;
      c *= exp(-vec3(1.08, 0.30, 0.16) * path);
      float fog = 1.0 - exp(-(0.02 + 1.85 * pow(far, 1.32)) * m);
      return mix(c, wCol, fog);
    }
  `;

  const SHADOW_SAMPLE_GLSL = `
    uniform sampler2D uShadowMap;
    float sampleShadow3D(vec4 sc) {
      vec3 p = sc.xyz * 0.5 + 0.5;
      if (p.x < 0.01 || p.x > 0.99 || p.y < 0.01 || p.y > 0.99 || p.z < 0.0 || p.z > 1.0) return 1.0;
      float bias = 0.0032;
      float texel = 1.0 / ${SHADOW_SIZE}.0;
      float s = 0.0;
      s += step(p.z - bias, texture2D(uShadowMap, p.xy + vec2(-1.4, -1.4) * texel).r);
      s += step(p.z - bias, texture2D(uShadowMap, p.xy + vec2( 1.4, -1.4) * texel).r);
      s += step(p.z - bias, texture2D(uShadowMap, p.xy).r) * 2.0;
      s += step(p.z - bias, texture2D(uShadowMap, p.xy + vec2(-1.4,  1.4) * texel).r);
      s += step(p.z - bias, texture2D(uShadowMap, p.xy + vec2( 1.4,  1.4) * texel).r);
      return s / 6.0;
    }
  `;

  const COMMON = `
    vec3 lin(vec3 c) { return c * c; }
    vec3 disp(vec3 c) { return sqrt(max(c, 0.0)); }
  `;

  const CAUSTIC = `
    uniform vec4 uCausticPhase, uCausticPhaseB;
    float web(vec2 p, vec4 t) {
      vec2 i = p; float c = 1.0;
      for (int n = 0; n < 2; n++) {
        i = p + vec2(cos(t.x - i.x) + sin(t.y + i.y), sin(t.z - i.y) + cos(t.w + i.x));
        c += 1.0 / length(vec2(p.x * 0.005 / sin(i.x + t.x), p.y * 0.005 / cos(i.y + t.y)));
      }
      return pow(abs(1.17 - pow(c / 4.0, 1.4)), 8.0);
    }
    float caustics(vec2 w, vec4 carried) {
      float a = web(w / 210.0 - carried.xy, uCausticPhase);
      float b = web(mat2(0.80, -0.60, 0.60, 0.80) * w / 287.0 + 0.37 - carried.zw, uCausticPhaseB);
      return min(1.7, min(a, b) * 0.9 + (a + b) * 0.42);
    }
  `;

  const DOME_VS = `
    attribute vec2 aPos;
    varying vec2 vNdc;
    varying vec2 vWorld;
    uniform vec4 uView;
    void main() {
      vNdc = aPos;
      vWorld = uView.xy + vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5) * uView.zw;
      gl_Position = vec4(aPos, 0.9999, 1.0);
    }
  `;

  const DOME_FS = COMMON + `
    varying vec2 vNdc;
    varying vec2 vWorld;
    uniform vec4 uView;
    uniform vec3 uCam3D, uScatter, uSun, uAmbient, uGrade;
    uniform float uBio, uTime3D, uVeil;
    void main() {
      vec2 rayXY = (vWorld - vec2(${X0.toFixed(1)} + uCam3D.x, ${Y0.toFixed(1)} + uCam3D.y)) / ${FOCAL.toFixed(1)};
      vec3 dir = normalize(vec3(rayXY.x, rayXY.y, 1.0));
      float up = clamp(-dir.y, -1.0, 1.0);
      vec3 sc = lin(uScatter), sn = lin(uSun), am = lin(uAmbient);
      // Volumetric ocean column: deep cobalt-emerald abyss below, luminous emerald-aqua cathedral water above.
      vec3 deepCol = sc * vec3(0.28, 0.46, 0.54);
      vec3 midCol = sc * vec3(0.95, 1.12, 1.05) + am * 0.05;
      vec3 zenithCol = sc * 1.85 + sn * 0.16 + am * 0.20;
      vec3 col = mix(deepCol, midCol, smoothstep(-0.42, 0.04, up));
      col = mix(col, zenithCol, smoothstep(0.02, 0.52, up));
      // Subtle forward-scattered sun aureole through water from above-left.
      vec3 sunTo = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      float halo = pow(max(0.0, dot(dir, sunTo)), 5.0);
      float wide = pow(max(0.0, dot(dir, sunTo)), 1.8);
      col += (sn * 0.26 + am * 0.10) * (halo * 0.85 + wide * 0.28);
      // Subtle drifting deep-water silky density veins far behind the kelp forest.
      float v = 0.5 + 0.5 * sin(dir.x * 9.0 + uTime3D * 0.14 + sin(dir.y * 14.0 - uTime3D * 0.11));
      col *= 0.94 + 0.10 * v;
      if (uBio > 0.0) col *= mix(1.0, 0.62, uBio);
      col *= lin(uGrade);
      col = mix(col, mix(sc * 1.25, sc * 0.45, clamp((vWorld.y - uView.y) / uView.w, 0.0, 1.0)), uVeil);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // 3D Terrain Seabed Mesh with triplanar rock + sand PBR blending, normal maps, real 3D shadows & caustics.
  const TERRAIN_VS = `
    attribute vec3 aPos;
    attribute vec3 aNormal;
    attribute float aRock;
    uniform vec4 uView;
    uniform mat4 uLightVP;
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying float vRock;
    varying vec4 vShadow;
    varying vec2 vWorld;
    ${PROJECT_GLSL}
    void main() {
      vPos3D = aPos;
      vNormal = normalize(aNormal);
      vRock = aRock;
      vShadow = uLightVP * vec4(aPos, 1.0);
      float dZ;
      gl_Position = project3D(aPos, uView, vWorld, dZ);
    }
  `;

  const TERRAIN_FS = COMMON + CAUSTIC + SHADOW_SAMPLE_GLSL + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying float vRock;
    varying vec4 vShadow;
    varying vec2 vWorld;
    uniform vec4 uView, uWebShift;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uCaustic, uMurk, uBio, uSat, uTime3D;
    uniform sampler2D uRockAlb, uRockNR, uSandAlb, uSandNR;
    ${WATER_OPTICS_GLSL}
    vec4 triTex(sampler2D tex, vec3 P, vec3 w, float scale) {
      vec4 cx = texture2D(tex, P.yz * scale);
      vec4 cy = texture2D(tex, P.xz * scale);
      vec4 cz = texture2D(tex, P.xy * scale);
      return cx * w.x + cy * w.y + cz * w.z;
    }
    void main() {
      vec3 N0 = normalize(vNormal);
      vec3 triW = pow(abs(N0), vec3(4.0));
      triW /= max(0.0001, triW.x + triW.y + triW.z);

      // Two-scale blend eliminates visible repetition across 4400-unit seabed panorama.
      float s1 = 0.00145, s2 = 0.00047;
      vec3 rCol = mix(lin(triTex(uRockAlb, vPos3D, triW, s1).rgb), lin(triTex(uRockAlb, vPos3D + 317.0, triW, s2).rgb), 0.36);
      vec3 sCol = mix(lin(triTex(uSandAlb, vPos3D, triW, s1 * 1.15).rgb), lin(triTex(uSandAlb, vPos3D + 193.0, triW, s2 * 1.2).rgb), 0.34);
      vec4 rNR = mix(triTex(uRockNR, vPos3D, triW, s1), triTex(uRockNR, vPos3D + 317.0, triW, s2), 0.35);
      vec4 sNR = mix(triTex(uSandNR, vPos3D, triW, s1 * 1.15), triTex(uSandNR, vPos3D + 193.0, triW, s2 * 1.2), 0.35);

      float upSlope = clamp(-N0.y, 0.0, 1.0); // metric Y is down -> -N0.y is upwardness!
      float rockMix = clamp(vRock + smoothstep(0.92, 0.68, upSlope) * 0.90, 0.0, 1.0);
      // Slight crevice darkening along rock-sand border for grounded realism
      float borderAO = 1.0 - 0.24 * exp(-pow((rockMix - 0.5) / 0.16, 2.0));
      vec3 albedo = mix(sCol, rCol, rockMix) * borderAO;
      albedo = mix(vec3(dot(albedo, vec3(0.30, 0.55, 0.15))), albedo, uSat);
      vec4 nr = mix(sNR, rNR, rockMix);
      vec3 pert = nr.rgb * 2.0 - 1.0;
      vec3 N = normalize(N0 + vec3(pert.x, -pert.z * 0.0 + pert.y * 0.35, pert.y) * 0.62 * (0.65 + 0.55 * rockMix));
      float rough = clamp(nr.a, 0.28, 0.95);

      vec3 L = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 V = normalize(eye - vPos3D);
      float sh = sampleShadow3D(vShadow);
      float nl = max(0.0, dot(N, L));
      float wrap = clamp(dot(N, L) * 0.55 + 0.45, 0.0, 1.0);
      float sky = clamp(-N.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 wCol = water3D(vPos3D, uScatter, uSun, uAmbient);
      vec3 tint = mix(vec3(1.0), wCol / max(max(wCol.r, wCol.g), max(wCol.b, 0.002)), 0.22) * 1.08;
      vec3 sun = lin(uSun) * tint, amb = lin(uAmbient) * tint;
      vec3 light = amb * mix(0.28, 0.72, sky) * borderAO + sun * wrap * 0.85 * mix(0.26, 1.0, sh);
      vec3 col = albedo * light;

      // Living projected caustics on rock/sand, crisply extinguished inside 3D kelp/fish shadows!
      float cNet = caustics(vPos3D.xz * vec2(0.85, 0.72) + N.xz * 24.0, uWebShift);
      float lit = smoothstep(0.10, 0.78, -N.y) * sh;
      vec3 baseAlb = mix(sCol * vec3(0.46, 0.50, 0.44), rCol * vec3(0.68, 0.70, 0.68), rockMix) * borderAO;
      baseAlb = mix(vec3(dot(baseAlb, vec3(0.30, 0.55, 0.15))), baseAlb, uSat * 0.90);
      col = baseAlb * (amb * mix(0.26, 0.68, sky) * borderAO + sun * wrap * 0.72 * mix(0.20, 1.0, sh));
      col += (baseAlb * 1.15 + 0.012) * sun * cNet * lit * uCaustic * 0.88;
      col *= 1.0 - 0.14 * lit * uCaustic;

      // Subtle wet sheen on shallow ridges
      vec3 H = normalize(L + V);
      float nh = max(0.0, dot(N, H));
      col += sun * pow(nh, mix(10.0, 48.0, 1.0 - rough)) * mix(0.03, 0.14, 1.0 - rough) * sh;
      col = col / (1.0 + col * 0.30);

      // Distant subtle bioluminescent benthic microbes in night/biolum mode
      if (uBio > 0.0) {
        float speck = pow(max(0.0, sin(vPos3D.x * 0.032 + uTime3D * 0.5) * sin(vPos3D.z * 0.029 - uTime3D * 0.4)), 14.0);
        col += vec3(0.03, 0.42, 0.52) * speck * uBio * 0.45 * rockMix;
      }

      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // TRELLIS 2 Full-360° 3D Environment Rock/Arch/Spire Props (real glTF PBR + triplanar detail + 3D shadows!)
  const PROP_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec2 aUv;
    uniform vec4 uView;
    uniform mat4 uLightVP;
    uniform vec3 uPropPos;     // world metric center base (X, Y, D)
    uniform vec3 uPropScale;   // scale x, y, z
    uniform float uPropYaw;
    uniform float uShadowPass;
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadow;
    varying vec2 vWorld;
    ${PROJECT_GLSL}
    void main() {
      // glTF Y-up (+X right, +Y up, +Z toward viewer) -> metric (X right, Y down, D away)
      vec3 local = vec3(aPos.x * uPropScale.x, aPos.y * uPropScale.y, aPos.z * uPropScale.z);
      float c = cos(uPropYaw), s = sin(uPropYaw);
      vec3 rotP = vec3(c * local.x + s * local.z, local.y, -s * local.x + c * local.z);
      vec3 nL = vec3(aNorm.x / max(0.01, uPropScale.x), aNorm.y / max(0.01, uPropScale.y), aNorm.z / max(0.01, uPropScale.z));
      vec3 rotN = normalize(vec3(c * nL.x + s * nL.z, nL.y, -s * nL.x + c * nL.z));
      vec3 P = uPropPos + vec3(rotP.x, -rotP.y, -rotP.z);
      vPos3D = P;
      vNormal = normalize(vec3(rotN.x, -rotN.y, -rotN.z));
      vUv = aUv;
      vShadow = uLightVP * vec4(P, 1.0);
      if (uShadowPass > 0.5) {
        gl_Position = vShadow;
        return;
      }
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;

  const PROP_FS = COMMON + CAUSTIC + SHADOW_SAMPLE_GLSL + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadow;
    varying vec2 vWorld;
    uniform vec4 uView, uWebShift;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uCaustic, uMurk, uBio, uSat, uPropBaseY;
    uniform sampler2D uSkin, uOrm, uBump, uRockAlb;
    ${WATER_OPTICS_GLSL}
    void main() {
      vec3 N0 = normalize(vNormal);
      vec3 baked = lin(texture2D(uSkin, vUv).rgb);
      vec3 orm = texture2D(uOrm, vUv).rgb;
      float ao = mix(0.38, 1.0, orm.r);
      float rough = clamp(orm.g, 0.30, 0.94);

      // Blend fine triplanar rock micro-grain onto close-up rocks so silhouettes & surfaces stay crisp.
      vec3 triW = pow(abs(N0), vec3(4.0)); triW /= max(0.0001, triW.x + triW.y + triW.z);
      vec3 micro = lin(texture2D(uRockAlb, vPos3D.yz * 0.0032).rgb) * triW.x
                 + lin(texture2D(uRockAlb, vPos3D.xz * 0.0032).rgb) * triW.y
                 + lin(texture2D(uRockAlb, vPos3D.xy * 0.0032).rgb) * triW.z;
      vec3 albedo = baked * mix(vec3(1.0), micro * 2.1, 0.28);
      // Convert bright green studio moss to deep wet cold-Pacific olive-brown-slate rock biofilm
      float moss = smoothstep(0.008, 0.055, albedo.g - max(albedo.r, albedo.b) * 0.88);
      float mLum = dot(albedo, vec3(0.30, 0.55, 0.15));
      albedo = mix(albedo, vec3(mLum) * vec3(0.50, 0.48, 0.34), moss * 0.94);
      // Grounding contact AO right where prop meets seabed!
      float hAbove = clamp((uPropBaseY - vPos3D.y) / 170.0, 0.0, 1.0);
      ao *= mix(0.36, 1.0, smoothstep(0.0, 1.0, hAbove));
      albedo = mix(vec3(dot(albedo, vec3(0.30, 0.55, 0.15))), albedo, uSat * 0.88);

      vec3 b = texture2D(uBump, vUv).xyz * 2.0 - 1.0;
      vec3 px = dFdx(vPos3D), py = dFdy(vPos3D);
      vec2 tx = dFdx(vUv), ty = dFdy(vUv);
      vec3 qx = cross(py, N0), qy = cross(N0, px);
      vec3 T = qx * tx.x + qy * ty.x, B = qx * tx.y + qy * ty.y;
      float sz = max(dot(T, T), dot(B, B));
      vec3 N = sz > 0.0 ? normalize(N0 + (T * b.x - B * b.y) * inversesqrt(sz) * 0.65 * smoothstep(0.3, 0.8, b.z)) : N0;

      vec3 L = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 V = normalize(eye - vPos3D);
      float sh = sampleShadow3D(vShadow);
      float wrap = clamp(dot(N, L) * 0.58 + 0.42, 0.0, 1.0);
      float sky = clamp(-N.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 wCol = water3D(vPos3D, uScatter, uSun, uAmbient);
      vec3 tint = mix(vec3(1.0), wCol / max(max(wCol.r, wCol.g), max(wCol.b, 0.002)), 0.22) * 1.08;
      vec3 sun = lin(uSun) * tint, amb = lin(uAmbient) * tint;
      vec3 light = amb * mix(0.24, 0.66, sky) * ao + sun * wrap * 0.72 * mix(0.20, 1.0, sh) * mix(0.55, 1.0, ao);
      vec3 col = albedo * light;

      float cNet = caustics(vPos3D.xz * vec2(0.95, 0.80) + N.xz * 20.0, uWebShift);
      float lit = smoothstep(0.05, 0.72, -N.y) * sh * ao;
      col += (albedo * 1.15 + 0.012) * sun * cNet * lit * uCaustic * 0.85;

      vec3 H = normalize(L + V);
      float nh = max(0.0, dot(N, H));
      col += sun * pow(nh, mix(10.0, 52.0, 1.0 - rough)) * mix(0.04, 0.18, 1.0 - rough) * sh * ao;
      float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.6) * smoothstep(0.0, 0.7, -N.y);
      col += (wCol * 1.1 + amb * 0.12) * rim * 0.36 * ao;
      col = col / (1.0 + col * 0.28);

      if (uBio > 0.0) {
        // Subtle pink/cyan fluorescence on coralline algae patches under biolum night lighting!
        float coralline = smoothstep(0.03, 0.14, baked.r - baked.g * 0.75);
        col += vec3(0.28, 0.06, 0.34) * coralline * uBio * 0.9 * ao;
      }

      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // Shared 3D kelp surge + live creature wake deflection (stipes & blades part in real 3D as fish/seal/mermaid swim through!)
  const KELP_SWAY_GLSL = `
    uniform float uTime3D;
    uniform vec4 uSwimPos[${MAX_SWIMMERS}]; // xyz metric + influence radius
    uniform vec4 uSwimVel[${MAX_SWIMMERS}]; // vx, vy, vz metric + active weight
    vec3 kelpSway(vec3 root, float h, float phase) {
      float flex = pow(clamp(h, 0.0, 1.0), 1.35);
      // Natural organic helical vine curve so stipes never look like rigid vertical poles!
      float vineX = sin(h * 3.8 + phase) * 68.0 * sin(h * 2.4 + 0.3) + sin(h * 1.7 + phase * 1.3) * 44.0 * flex;
      float vineZ = cos(h * 3.3 + phase * 0.8) * 52.0 * flex;
      // Pacific groundswell arching steadily + lazy orbital surge.
      float surgeX = sin(uTime3D * 0.62 + root.x * 0.0014 + root.z * 0.0011 + phase) * 115.0
                   + sin(uTime3D * 1.28 + h * 3.4 + phase * 1.7) * 32.0;
      float surgeZ = cos(uTime3D * 0.48 + root.z * 0.0013 - root.x * 0.0009 + phase) * 64.0;
      // Floating surface canopy bend near top 28%
      float canopy = smoothstep(0.68, 1.0, h);
      float driftX = canopy * (230.0 + 85.0 * sin(uTime3D * 0.35 + phase));
      vec3 off = vec3(vineX + (surgeX + driftX) * flex, canopy * 52.0, vineZ + surgeZ * flex);
      // Real-time 3D wake parting around passing mermaid, seals, salmon, and sardine bait balls!
      vec3 cur = vec3(root.x + off.x, root.y - h * (root.y - Y_SURF_3D), root.z + off.z);
      for (int i = 0; i < ${MAX_SWIMMERS}; i++) {
        vec4 sp = uSwimPos[i];
        if (sp.w <= 1.0) continue;
        vec3 d = cur - sp.xyz;
        float dist = length(d) + 0.01;
        float reach = sp.w * 2.15;
        if (dist < reach) {
          float push = pow(1.0 - dist / reach, 1.7) * uSwimVel[i].w;
          vec3 rad = d / dist;
          // Push radially outward + slightly trail along swimmer's slipstream
          off += (rad * (sp.w * 1.05) + uSwimVel[i].xyz * 0.28) * push * smoothstep(0.05, 0.35, h);
        }
      }
      return off;
    }
  `;

  // Instanced 3D Kelp Stipes (smooth 6-sided tapered tubes anchored on rock ridges)
  const STIPE_VS = PROJECT_GLSL + KELP_SWAY_GLSL + `
    attribute vec3 aTube;      // x: cos(theta), y: sin(theta), z: height fraction h (0..1)
    attribute vec4 aInst;      // root X, root Y, root D, radius base
    attribute vec4 aMeta;      // topHeight, phase, bendScale, seed
    uniform vec4 uView;
    uniform mat4 uLightVP;
    uniform float uShadowPass;
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec4 vShadow;
    varying vec2 vWorld;
    varying float vH;
    void main() {
      float h = aTube.z;
      vH = h;
      vec3 root = aInst.xyz;
      float height = aMeta.x;
      vec3 off = kelpSway(root, h, aMeta.y) * aMeta.z;
      vec3 offNext = kelpSway(root, min(1.0, h + 0.05), aMeta.y) * aMeta.z;
      vec3 center = vec3(root.x + off.x, root.y - h * height + off.y, root.z + off.z);
      vec3 tang = normalize(vec3(offNext.x - off.x, -0.05 * height + offNext.y - off.y, offNext.z - off.z));
      vec3 ref = abs(tang.z) < 0.8 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
      vec3 r1 = normalize(cross(tang, ref)), r2 = cross(tang, r1);
      float rad = aInst.w * mix(1.0, 0.42, h);
      vec3 n = normalize(r1 * aTube.x + r2 * aTube.y);
      vec3 P = center + n * rad;
      vPos3D = P;
      vNormal = n;
      vShadow = uLightVP * vec4(P, 1.0);
      if (uShadowPass > 0.5) { gl_Position = vShadow; return; }
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;

  const STIPE_FS = COMMON + SHADOW_SAMPLE_GLSL + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec4 vShadow;
    varying vec2 vWorld;
    varying float vH;
    uniform vec4 uView;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uMurk, uBio;
    ${WATER_OPTICS_GLSL}
    void main() {
      vec3 N = normalize(vNormal);
      vec3 L = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      float sh = sampleShadow3D(vShadow);
      vec3 baseCol = mix(vec3(0.068, 0.056, 0.012), vec3(0.185, 0.128, 0.022), vH);
      vec3 wCol = water3D(vPos3D, uScatter, uSun, uAmbient);
      vec3 light = lin(uAmbient) * mix(0.32, 0.78, clamp(-N.y * 0.5 + 0.5, 0.0, 1.0))
                 + lin(uSun) * clamp(dot(N, L) * 0.6 + 0.4, 0.0, 1.0) * 0.85 * mix(0.38, 1.0, sh);
      vec3 col = baseCol * light;
      col += baseCol * lin(uSun) * 0.55 * pow(max(0.0, -dot(N, L)), 1.4) * (0.4 + 0.6 * vH);
      if (uBio > 0.0) col += vec3(0.04, 0.24, 0.22) * uBio * 0.22;
      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // Instanced 3D Corrugated Kelp Blades + Pneumatocyst Gas Bladders (textured with kelp_frond_atlas.png)
  const BLADE_VS = PROJECT_GLSL + KELP_SWAY_GLSL + `
    attribute vec3 aBlade;     // x: across (-0.5..0.5), y: along (0..1), z: arch curl
    attribute vec4 aBInst;     // root X, root Y, root D, blade length
    attribute vec4 aBMeta;     // h along stipe, stipeHeight, stipePhase, bladeAzimuth
    attribute vec2 aBShape;    // width ratio, tilt/droop phase
    uniform vec4 uView;
    uniform mat4 uLightVP;
    uniform float uShadowPass;
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadow;
    varying vec2 vWorld;
    varying float vAlong;
    void main() {
      vec3 root = aBInst.xyz;
      float len = aBInst.w;
      float h = aBMeta.x, stipeH = aBMeta.y, stipePh = aBMeta.z, az = aBMeta.w;
      vec3 off = kelpSway(root, h, stipePh);
      vec3 attach = vec3(root.x + off.x, root.y - h * stipeH + off.y, root.z + off.z);

      // Build curved, twisted, undulating 3D frond extending outward from pneumatocyst base.
      float u = aBlade.x, v = aBlade.y;
      float w = len * aBShape.x;
      float swell = sin(uTime3D * 1.45 + stipePh * 2.1 + v * 4.4 + aBShape.y);
      float ripple = sin(uTime3D * 2.35 + v * 7.8 + u * 3.0 + aBShape.y * 1.7);
      // Outward float direction sweeps upward and gracefully downstream with the current (not flat umbrellas!)
      float canopyH = smoothstep(0.62, 1.0, h);
      vec3 outDir = normalize(vec3(cos(az) * 0.68 + 0.65 + 0.55 * canopyH, -0.58 + 0.52 * canopyH + 0.22 * sin(aBShape.y), sin(az) * 0.68));
      vec3 up = vec3(0.0, -1.0, 0.0);
      vec3 side = normalize(cross(outDir, abs(outDir.y) > 0.92 ? vec3(0.0, 0.0, 1.0) : up));
      vec3 perp = normalize(cross(side, outDir));

      float arch = len * (0.20 * sin(v * 3.14159) + 0.14 * v * v * swell + 0.045 * v * ripple);
      float twist = (v * 0.95 * sin(aBShape.y) + 0.30 * swell * v);
      vec3 sRot = side * cos(twist) + perp * sin(twist);
      vec3 pRot = perp * cos(twist) - side * sin(twist);

      vec3 P = attach + outDir * (v * len) + sRot * (u * w) + pRot * (arch + aBlade.z * w * 0.16);
      // Analytic surface normal for crisp sunlit corrugated sheen + translucent backlight!
      vec3 tOut = normalize(outDir + pRot * (0.14 * 3.14159 * cos(v * 3.14159) + 0.16 * v * swell));
      vec3 tSide = normalize(sRot + pRot * (0.16 * aBlade.z));
      vNormal = normalize(cross(tSide, tOut));
      vPos3D = P;
      vUv = vec2(u + 0.5, 1.0 - v); // V=1 base bladder, V=0 tip
      vAlong = v;
      vShadow = uLightVP * vec4(P, 1.0);
      if (uShadowPass > 0.5) { gl_Position = vShadow; return; }
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;

  const BLADE_FS = COMMON + CAUSTIC + SHADOW_SAMPLE_GLSL + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadow;
    varying vec2 vWorld;
    varying float vAlong;
    uniform vec4 uView, uWebShift;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uCaustic, uMurk, uBio, uSat, uTime3D, uShadowPass;
    uniform sampler2D uFrond;
    ${WATER_OPTICS_GLSL}
    void main() {
      vec4 tex = texture2D(uFrond, vUv);
      if (tex.a < 0.34) discard;
      if (uShadowPass > 0.5) { OUT = vec4(1.0); return; }

      vec3 N = normalize(gl_FrontFacing ? vNormal : -vNormal);
      vec3 L = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 V = normalize(eye - vPos3D);
      vec3 albedo = lin(tex.rgb) * vec3(1.18, 0.92, 0.38);
      albedo = mix(vec3(dot(albedo, vec3(0.30, 0.55, 0.15))), albedo, uSat * 1.24);

      float sh = sampleShadow3D(vShadow);
      vec3 wCol = water3D(vPos3D, uScatter, uSun, uAmbient);
      vec3 sun = lin(uSun), amb = lin(uAmbient);
      float nl = clamp(dot(N, L), 0.0, 1.0);
      vec3 front = albedo * (amb * 0.36 + sun * (0.24 + 0.76 * nl) * mix(0.30, 1.0, sh));

      // Subsurface golden-amber backlight: sun shining *through* translucent kelp lamina!
      float back = pow(clamp(dot(-V, L), 0.0, 1.0), 1.8) * 0.95 + clamp(-dot(N, L), 0.0, 1.0) * 0.65;
      vec3 trans = albedo * vec3(1.85, 1.18, 0.22) * (sun * back * 1.45 * mix(0.38, 1.0, sh) + wCol * 0.52);
      // Wet cuticle caustics & specular sheen
      float cNet = caustics(vPos3D.xz * 0.9 + vPos3D.y * 0.25, uWebShift);
      vec3 H = normalize(L + V);
      float spec = pow(max(0.0, dot(N, H)), 24.0) * 0.24 * sh;
      vec3 col = front + trans * (0.45 + 0.55 * vAlong) + sun * (cNet * 0.16 * sh + spec);
      col = col / (1.0 + col * 0.26);

      if (uBio > 0.0) {
        float rim = pow(1.0 - abs(dot(N, V)), 2.5);
        col += vec3(0.05, 0.55, 0.48) * rim * uBio * (0.4 + 0.6 * sin(uTime3D * 1.2 + vPos3D.y * 0.02)) * 0.55;
      }

      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // Overhead 3D Gerstner Ocean Surface Mesh with true Snell's Window & Total Internal Reflection!
  const SURF_VS = PROJECT_GLSL + `
    attribute vec2 aGrid;      // 0..1 across X and D
    uniform vec4 uView;
    uniform float uTime3D;
    uniform vec4 uRipple[4];
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vWorld;
    float waveH(vec2 p) {
      float t = uTime3D;
      float h = sin(p.x * 0.0028 + p.y * 0.0014 - t * 1.35) * 44.0
              + sin(p.x * 0.0056 - p.y * 0.0037 - t * 1.85 + 1.2) * 26.0
              + sin(p.x * 0.0112 + p.y * 0.0081 + t * 2.45 + 0.5) * 12.0;
      for (int i = 0; i < 4; i++) {
        vec4 r = uRipple[i];
        if (r.w <= 0.0) continue;
        float dist = length(p - vec2(r.x, 1950.0));
        float x = (dist - r.z) / 90.0;
        h += sin(x * 3.0) * exp(-x * x * 0.45) * r.w * 28.0;
      }
      return h;
    }
    void main() {
      float D = mix(1250.0, 8200.0, aGrid.y * aGrid.y);
      float spanX = 4800.0 + D * 0.92;
      float X = X0_3D + (aGrid.x - 0.5) * spanX * 2.0;
      float h0 = waveH(vec2(X, D));
      float hx = waveH(vec2(X + 42.0, D));
      float hz = waveH(vec2(X, D + 42.0));
      vec3 P = vec3(X, Y_SURF_3D + h0, D);
      // Surface normal points downward (+Y) into the ocean!
      vNormal = normalize(vec3(-(hx - h0) / 42.0, 1.0, -(hz - h0) / 42.0));
      vPos3D = P;
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;

  const SURF_FS = COMMON + CAUSTIC + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vWorld;
    uniform vec4 uView, uWebShift;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uMurk, uBio, uTime3D;
    ${WATER_OPTICS_GLSL}
    void main() {
      vec3 N = normalize(vNormal);
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 toEye = normalize(eye - vPos3D);
      // Cosine of upward angle relative to Snell critical cone (~48.6° => cos ≈ 0.66)
      float cosUp = clamp(dot(N, toEye), 0.0, 1.0);
      float snell = smoothstep(0.32, 0.72, cosUp);
      vec3 sc = lin(uScatter), sn = lin(uSun), am = lin(uAmbient);
      // Inside Snell's window: bright refracted sky & dappled coastal canopy light!
      float cNet = caustics(vPos3D.xz * vec2(0.55, 0.45), uWebShift);
      vec3 skyLight = am * 1.45 + sn * (0.68 + 0.52 * cNet);
      // Outside Snell's window: total internal reflection of shimmering emerald-teal ocean & golden kelp canopy
      float kelpCanopy = smoothstep(0.35, 0.78, sin(vPos3D.x * 0.0021 + sin(vPos3D.z * 0.0017)) * 0.5 + 0.5);
      vec3 tir = mix(sc * 1.35 + am * 0.14, vec3(0.18, 0.15, 0.04) * (0.6 + 0.7 * sn), kelpCanopy * 0.45);
      // Silver crest sparkle along steep facets facing sun
      vec3 L = normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      float crest = pow(max(0.0, dot(reflect(-toEye, N), -L)), 12.0);
      vec3 col = mix(tir, skyLight, snell) + sn * vec3(0.88, 0.98, 1.0) * (crest * 0.65 + cNet * 0.14);
      if (uBio > 0.0) col *= mix(1.0, 0.48, uBio);
      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk * 0.72);
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // 3D Volumetric Cathedral God-Ray Shafts aligned directly to SUN_DIR and drifting across the 3D kelp canopy!
  const SHAFT_VS = PROJECT_GLSL + `
    attribute vec2 aQuad;      // x: across (-0.5..0.5), y: 0 top surface .. 1 bottom
    attribute vec4 aShaft;     // top X, top D, width, tiltPhase
    uniform vec4 uView;
    uniform mat4 uLightVP;
    varying vec2 vUv;
    varying vec3 vPos3D;
    varying vec2 vWorld;
    varying vec4 vShadow;
    void main() {
      float w = aShaft.z;
      vec3 top = vec3(aShaft.x, Y_SURF_3D, aShaft.y);
      // Slant along light ray (-SUN_DIR) downward into ocean!
      vec3 rayDir = -normalize(vec3(${SUN_DIR[0].toFixed(4)}, ${SUN_DIR[1].toFixed(4)}, ${SUN_DIR[2].toFixed(4)}));
      float len = 2150.0;
      vec3 P = top + rayDir * (aQuad.y * len) + vec3(aQuad.x * w * (1.0 + aQuad.y * 0.65), 0.0, 0.0);
      vPos3D = P;
      vUv = vec2(aQuad.x + 0.5, aQuad.y);
      vShadow = uLightVP * vec4(P, 1.0);
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;

  const SHAFT_FS = COMMON + SHADOW_SAMPLE_GLSL + `
    varying vec2 vUv;
    varying vec3 vPos3D;
    varying vec2 vWorld;
    varying vec4 vShadow;
    uniform vec3 uCam3D, uRay;
    uniform float uTime3D;
    void main() {
      float edgeX = sin(vUv.x * 3.14159);
      float ribbon = 0.55 + 0.45 * sin(vUv.x * 16.0 + uTime3D * 0.45 + vPos3D.z * 0.004);
      float fall = smoothstep(0.0, 0.08, vUv.y) * exp(-vUv.y * 2.15) * smoothstep(1.0, 0.65, vUv.y);
      float flicker = 0.72 + 0.28 * sin(uTime3D * 0.8 + vPos3D.x * 0.003);
      float sh = sampleShadow3D(vShadow);
      float a = edgeX * edgeX * ribbon * fall * flicker * 0.82 * mix(0.22, 1.0, sh);
      vec3 c = uRay * vec3(1.15, 1.25, 0.95) * a * 1.45;
      OUT = vec4(max(c, 0.0), 0.0); // additive blending for luminous volumetric light shafts
    }
  `;

  // Exact world-anchored TRELLIS 2 3D prop placements across spock/scotty/picard.
  // Coordinates are in metric space (X right, Y seated flush on terrainMetricY, D away).
  // Kept coherent with C++ kKelpRocks so crawlers/flatfish rest on real 3D rock shelves!
  const PROP_SPECS = [
    // Foreground reef rock shelves (z ≈ 0.86..0.94 -> D ≈ 1540..1690) — seated deeply into seabed sand!
    { asset: "kelp_boulder_a", wx: 680,  z: 0.90, sx: 480, sy: 290, sz: 440, yaw: 0.18, sink: 86 },   // spock shelf 1
    { asset: "kelp_boulder_a", wx: 1200, z: 0.88, sx: 390, sy: 350, sz: 360, yaw: 1.82, sink: 92 },   // spock cluster
    { asset: "kelp_boulder_a", wx: 2050, z: 0.91, sx: 460, sy: 270, sz: 420, yaw: -0.62, sink: 82 },  // scotty left shelf
    { asset: "kelp_boulder_a", wx: 2740, z: 0.89, sx: 480, sy: 285, sz: 430, yaw: 2.35, sink: 88 },   // scotty right shelf
    { asset: "kelp_boulder_a", wx: 3560, z: 0.90, sx: 510, sy: 320, sz: 460, yaw: -0.15, sink: 112 }, // picard canyon ledge
    { asset: "kelp_boulder_a", wx: 4110, z: 0.86, sx: 440, sy: 410, sz: 400, yaw: 2.15, sink: 118 },  // picard right boulder

    // Hero 3D natural rock arches (fish & mermaid genuinely swim BEHIND & UNDER them in hardware Z!)
    { asset: "kelp_arch",      wx: 2390, z: 0.65, sx: 1120, sy: 760, sz: 620, yaw: 0.08, sink: 95 },  // scotty centerpiece arch
    { asset: "kelp_arch",      wx: 3880, z: 0.60, sx: 980,  sy: 720, sz: 580, yaw: -0.16, sink: 110 }, // picard canyon arch

    // Mid-ground boulders & kelp holdfast ridges (z ≈ 0.50..0.76 -> D ≈ 1860..2650)
    { asset: "kelp_boulder_a", wx: 240,  z: 0.72, sx: 540, sy: 440, sz: 480, yaw: 0.75, sink: 80 },
    { asset: "kelp_boulder_a", wx: 1020, z: 0.64, sx: 620, sy: 350, sz: 540, yaw: 2.55, sink: 70 },
    { asset: "kelp_spire",     wx: 1460, z: 0.56, sx: 560, sy: 1020, sz: 480, yaw: 0.52, sink: 110 },
    { asset: "kelp_boulder_a", wx: 1840, z: 0.62, sx: 520, sy: 410, sz: 460, yaw: 1.92, sink: 78 },
    { asset: "kelp_boulder_a", wx: 3040, z: 0.66, sx: 560, sy: 430, sz: 490, yaw: -0.95, sink: 80 },
    { asset: "kelp_spire",     wx: 4300, z: 0.54, sx: 640, sy: 1220, sz: 560, yaw: 2.65, sink: 130 },
    { asset: "kelp_boulder_a", wx: 3420, z: 0.52, sx: 610, sy: 510, sz: 540, yaw: 0.44, sink: 92 },

    // Far parallax sea-stacks & reef ridges framing the emerald canyon (z ≈ 0.24..0.44 -> D ≈ 2900..4700)
    { asset: "kelp_spire",     wx: 180,  z: 0.36, sx: 1150, sy: 1950, sz: 900, yaw: 0.90, sink: 190 },
    { asset: "kelp_boulder_a", wx: 820,  z: 0.32, sx: 1100, sy: 760,  sz: 920, yaw: 2.10, sink: 150 },
    { asset: "kelp_spire",     wx: 1580, z: 0.28, sx: 1080, sy: 1750, sz: 880, yaw: -0.60, sink: 180 },
    { asset: "kelp_boulder_a", wx: 2220, z: 0.30, sx: 1380, sy: 680,  sz: 1020, yaw: 0.94, sink: 130 },
    { asset: "kelp_spire",     wx: 2880, z: 0.26, sx: 1260, sy: 2100, sz: 980, yaw: 1.75, sink: 200 },
    { asset: "kelp_boulder_a", wx: 3650, z: 0.34, sx: 1020, sy: 820,  sz: 890, yaw: -1.35, sink: 160 },
    { asset: "kelp_spire",     wx: 4320, z: 0.29, sx: 1340, sy: 2250, sz: 1020, yaw: 0.30, sink: 210 },
  ];

  // Giant kelp holdfast cluster specs (screen-proportional wx & depth z) — leaves central viewing swim lanes open!
  const KELP_CLUSTERS = [
    // spock left-mid lush forest
    { wx: 180,  z: 0.78, stipes: 5 }, { wx: 420,  z: 0.54, stipes: 5 }, { wx: 760,  z: 0.42, stipes: 4 },
    { wx: 1080, z: 0.68, stipes: 4 }, { wx: 1420, z: 0.48, stipes: 5 }, { wx: 560,  z: 0.28, stipes: 4 },
    { wx: 1260, z: 0.30, stipes: 4 },
    // scotty cathedral framing (flanks the centerpiece rock arch at wx=2390)
    { wx: 1740, z: 0.72, stipes: 5 }, { wx: 1960, z: 0.44, stipes: 4 }, { wx: 2140, z: 0.32, stipes: 3 },
    { wx: 2660, z: 0.46, stipes: 4 }, { wx: 2920, z: 0.70, stipes: 5 }, { wx: 3120, z: 0.34, stipes: 4 },
    { wx: 2420, z: 0.26, stipes: 3 },
    // picard towering vertical kelp pillars rising toward Snell's window!
    { wx: 3320, z: 0.74, stipes: 5 }, { wx: 3560, z: 0.50, stipes: 4 }, { wx: 3920, z: 0.36, stipes: 4 },
    { wx: 4160, z: 0.66, stipes: 5 }, { wx: 4340, z: 0.44, stipes: 4 }, { wx: 3440, z: 0.28, stipes: 3 },
  ];

  class KelpWorld3D {
    constructor(gl, renderer) {
      this.gl = gl;
      this.renderer = renderer;
      this.ready = false;
      this.loading = false;
      this.programs = {};
      this.textures = {};
      this.props = {};
      this.propInstances = [];
      this.swimmerPos = new Float32Array(MAX_SWIMMERS * 4);
      this.swimmerVel = new Float32Array(MAX_SWIMMERS * 4);
      this.canyonKey = "";
      if (renderer.gl2) this._initGL();
    }

    _prog(vs, fs) {
      const gl = this.gl;
      const headV = "#version 300 es\nprecision highp float;\n#define attribute in\n#define varying out\n";
      const headF = "#version 300 es\nprecision highp float;\n#define varying in\n#define texture2D texture\nout vec4 fragColor;\n#define OUT fragColor\n";
      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
          throw new Error(`world3d shader: ${gl.getShaderInfoLog(sh)}`);
        }
        return sh;
      };
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, headV + vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, headF + fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`world3d link: ${gl.getProgramInfoLog(p)}`);
      }
      const u = {}, a = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const name = gl.getActiveUniform(p, i).name.replace("[0]", "");
        u[name] = gl.getUniformLocation(p, name);
      }
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
        const name = gl.getActiveAttrib(p, i).name;
        a[name] = gl.getAttribLocation(p, name);
      }
      return { p, u, a };
    }

    _initGL() {
      const gl = this.gl;
      this.programs = {
        dome: this._prog(DOME_VS, DOME_FS),
        terrain: this._prog(TERRAIN_VS, TERRAIN_FS),
        prop: this._prog(PROP_VS, PROP_FS),
        stipe: this._prog(STIPE_VS, STIPE_FS),
        blade: this._prog(BLADE_VS, BLADE_FS),
        surf: this._prog(SURF_VS, SURF_FS),
        shaft: this._prog(SHAFT_VS, SHAFT_FS),
      };
      this._buildShadowFBO();
      this.dummyShadowTex = this._blankTex([255, 255, 255, 255]);
      this._buildSurfaceMesh();
      this._buildShaftMesh();
      this._buildStipeGeometry();
      this._buildBladeGeometry();
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this._buildWorldGeometry(3200, 4400);
    }

    _buildShadowFBO() {
      const gl = this.gl;
      this.shadowTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.shadowFBO = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _buildWorldGeometry(canyonX0, canyonX1) {
      this.canyonKey = `${Math.round(canyonX0)}_${Math.round(canyonX1)}`;
      this._buildTerrainMesh(canyonX0, canyonX1);
      this._buildPropsPlacement(canyonX0, canyonX1);
      this._buildKelpInstances(canyonX0, canyonX1);
    }

    _buildTerrainMesh(canyonX0, canyonX1) {
      const gl = this.gl, NX = 160, NZ = 76;
      const verts = new Float32Array((NX + 1) * (NZ + 1) * 7);
      const posAt = (ix, iz) => {
        const u = ix / NX, v = iz / NZ;
        const D = lerp(1080.0, 8400.0, v * v);
        const halfSpan = 3400.0 + D * 0.72;
        const X = X0 + (u - 0.5) * 2.0 * halfSpan;
        return [X, terrainMetricY(X, D, canyonX0, canyonX1), D];
      };
      let k = 0;
      for (let iz = 0; iz <= NZ; iz++) for (let ix = 0; ix <= NX; ix++) {
        const [X, Y, D] = posAt(ix, iz);
        const eps = 36.0;
        const yL = terrainMetricY(X - eps, D, canyonX0, canyonX1);
        const yR = terrainMetricY(X + eps, D, canyonX0, canyonX1);
        const yB = terrainMetricY(X, Math.max(1250, D - eps), canyonX0, canyonX1);
        const yF = terrainMetricY(X, D + eps, canyonX0, canyonX1);
        // Upward normal in metric space has negative Y!
        const nx = (yR - yL) / (2 * eps), ny = -1.0, nz = (yF - yB) / (2 * eps);
        const nl = Math.hypot(nx, ny, nz);
        const baseSlope = 1365.0 + 0.140 * (D - 1468.0);
        const rock = clamp(smoothstep(0.05, 0.35, (baseSlope - Y) / 170.0) + 0.18 * Math.sin(X * 0.0021 + D * 0.0019), 0, 1);
        verts[k++] = X; verts[k++] = Y; verts[k++] = D;
        verts[k++] = nx / nl; verts[k++] = ny / nl; verts[k++] = nz / nl;
        verts[k++] = rock;
      }
      const idx = new Uint32Array(NX * NZ * 6);
      let q = 0;
      for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) {
        const a = iz * (NX + 1) + ix, b = a + 1, c = a + NX + 1, d = c + 1;
        idx[q++] = a; idx[q++] = c; idx[q++] = b;
        idx[q++] = b; idx[q++] = c; idx[q++] = d;
      }
      if (!this.terrainVAO) this.terrainVAO = gl.createVertexArray();
      if (!this.terrainVBO) this.terrainVBO = gl.createBuffer();
      if (!this.terrainEBO) this.terrainEBO = gl.createBuffer();
      gl.bindVertexArray(this.terrainVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVBO);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainEBO);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      const a = this.programs.terrain.a;
      gl.enableVertexAttribArray(a.aPos); gl.vertexAttribPointer(a.aPos, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(a.aNormal); gl.vertexAttribPointer(a.aNormal, 3, gl.FLOAT, false, 28, 12);
      gl.enableVertexAttribArray(a.aRock); gl.vertexAttribPointer(a.aRock, 1, gl.FLOAT, false, 28, 24);
      gl.bindVertexArray(null);
      this.terrainCount = idx.length;
    }

    _buildSurfaceMesh() {
      const gl = this.gl, NX = 140, NZ = 56;
      const verts = new Float32Array((NX + 1) * (NZ + 1) * 2);
      let k = 0;
      for (let iz = 0; iz <= NZ; iz++) for (let ix = 0; ix <= NX; ix++) {
        verts[k++] = ix / NX; verts[k++] = iz / NZ;
      }
      const idx = new Uint32Array(NX * NZ * 6);
      let q = 0;
      for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) {
        const a = iz * (NX + 1) + ix, b = a + 1, c = a + NX + 1, d = c + 1;
        idx[q++] = a; idx[q++] = b; idx[q++] = c;
        idx[q++] = b; idx[q++] = d; idx[q++] = c;
      }
      this.surfVAO = gl.createVertexArray();
      gl.bindVertexArray(this.surfVAO);
      const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const ebo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      const a = this.programs.surf.a;
      gl.enableVertexAttribArray(a.aGrid); gl.vertexAttribPointer(a.aGrid, 2, gl.FLOAT, false, 8, 0);
      gl.bindVertexArray(null);
      this.surfCount = idx.length;
    }

    _buildShaftMesh() {
      const gl = this.gl, n = 22;
      const quad = new Float32Array([-0.5, 0, 0.5, 0, -0.5, 1, 0.5, 0, 0.5, 1, -0.5, 1]);
      const inst = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const u = (i + 0.5) / n;
        inst[i * 4 + 0] = lerp(-120, 4950, u) + (hash(i * 3.1) - 0.5) * 190;
        inst[i * 4 + 1] = lerp(1850, 4700, hash(i * 7.7));
        inst[i * 4 + 2] = lerp(180, 460, hash(i * 5.3));
        inst[i * 4 + 3] = hash(i * 11.9) * TAU;
      }
      this.shaftVAO = gl.createVertexArray();
      gl.bindVertexArray(this.shaftVAO);
      const qbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qbo); gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      const ibo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ibo); gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
      const a = this.programs.shaft.a;
      gl.bindBuffer(gl.ARRAY_BUFFER, qbo); gl.enableVertexAttribArray(a.aQuad); gl.vertexAttribPointer(a.aQuad, 2, gl.FLOAT, false, 8, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ibo); gl.enableVertexAttribArray(a.aShaft); gl.vertexAttribPointer(a.aShaft, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(a.aShaft, 1);
      gl.bindVertexArray(null);
      this.shaftCount = n;
    }

    _buildStipeGeometry() {
      const gl = this.gl, SEG = 18, SIDES = 6;
      const verts = new Float32Array((SEG + 1) * (SIDES + 1) * 3);
      let k = 0;
      for (let s = 0; s <= SEG; s++) for (let i = 0; i <= SIDES; i++) {
        const ang = (i / SIDES) * TAU;
        verts[k++] = Math.cos(ang); verts[k++] = Math.sin(ang); verts[k++] = s / SEG;
      }
      const idx = new Uint16Array(SEG * SIDES * 6);
      let q = 0;
      for (let s = 0; s < SEG; s++) for (let i = 0; i < SIDES; i++) {
        const a = s * (SIDES + 1) + i, b = a + 1, c = a + SIDES + 1, d = c + 1;
        idx[q++] = a; idx[q++] = b; idx[q++] = c;
        idx[q++] = b; idx[q++] = d; idx[q++] = c;
      }
      this.stipeVAO = gl.createVertexArray();
      gl.bindVertexArray(this.stipeVAO);
      const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const ebo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      this.stipeInstBuf = gl.createBuffer();
      this.stipeMetaBuf = gl.createBuffer();
      const a = this.programs.stipe.a;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.enableVertexAttribArray(a.aTube); gl.vertexAttribPointer(a.aTube, 3, gl.FLOAT, false, 12, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stipeInstBuf); gl.enableVertexAttribArray(a.aInst); gl.vertexAttribPointer(a.aInst, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(a.aInst, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stipeMetaBuf); gl.enableVertexAttribArray(a.aMeta); gl.vertexAttribPointer(a.aMeta, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(a.aMeta, 1);
      gl.bindVertexArray(null);
      this.stipeIdxCount = idx.length;
    }

    _buildBladeGeometry() {
      const gl = this.gl, NV = 7, NU = 3;
      const verts = new Float32Array((NV + 1) * (NU + 1) * 3);
      let k = 0;
      for (let v = 0; v <= NV; v++) for (let u = 0; u <= NU; u++) {
        const uu = u / NU - 0.5, vv = v / NV;
        // Subtle corrugated cupping along the blade width so highlights catch realistic edges
        const cup = Math.cos(uu * Math.PI) * 0.65 - 0.25 + 0.14 * Math.sin(vv * Math.PI * 5.0) * (uu * 2.0);
        verts[k++] = uu; verts[k++] = vv; verts[k++] = cup;
      }
      const idx = new Uint16Array(NV * NU * 6);
      let q = 0;
      for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
        const a = v * (NU + 1) + u, b = a + 1, c = a + NU + 1, d = c + 1;
        idx[q++] = a; idx[q++] = b; idx[q++] = c;
        idx[q++] = b; idx[q++] = d; idx[q++] = c;
      }
      this.bladeVAO = gl.createVertexArray();
      gl.bindVertexArray(this.bladeVAO);
      const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const ebo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      this.bladeInstBuf = gl.createBuffer();
      this.bladeMetaBuf = gl.createBuffer();
      this.bladeShapeBuf = gl.createBuffer();
      const a = this.programs.blade.a;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.enableVertexAttribArray(a.aBlade); gl.vertexAttribPointer(a.aBlade, 3, gl.FLOAT, false, 12, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeInstBuf); gl.enableVertexAttribArray(a.aBInst); gl.vertexAttribPointer(a.aBInst, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(a.aBInst, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeMetaBuf); gl.enableVertexAttribArray(a.aBMeta); gl.vertexAttribPointer(a.aBMeta, 4, gl.FLOAT, false, 16, 0); gl.vertexAttribDivisor(a.aBMeta, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeShapeBuf); gl.enableVertexAttribArray(a.aBShape); gl.vertexAttribPointer(a.aBShape, 2, gl.FLOAT, false, 8, 0); gl.vertexAttribDivisor(a.aBShape, 1);
      gl.bindVertexArray(null);
      this.bladeIdxCount = idx.length;
    }

    _buildPropsPlacement(canyonX0, canyonX1) {
      this.propInstances = PROP_SPECS.map(sp => {
        const D = metricD(sp.z);
        const X = X0 + (sp.wx - X0) * (D / FOCAL);
        const baseY = terrainMetricY(X, D, canyonX0, canyonX1) + (sp.sink || 55);
        return { ...sp, pos: [X, baseY, D], baseY: baseY - (sp.sink || 55) };
      });
    }

    _buildKelpInstances(canyonX0, canyonX1) {
      const gl = this.gl;
      const stInst = [], stMeta = [];
      const bInst = [], bMeta = [], bShape = [];
      let seed = 1;
      for (const cl of KELP_CLUSTERS) {
        const D0 = metricD(cl.z);
        const Xc = X0 + (cl.wx - X0) * (D0 / FOCAL);
        for (let i = 0; i < cl.stipes; i++, seed++) {
          const ang = hash(seed * 1.7) * TAU;
          const spread = lerp(35, 195, hash(seed * 2.9));
          const X = Xc + Math.cos(ang) * spread;
          const D = clamp(D0 + Math.sin(ang) * spread * 1.15, 1650, 4900);
          const Y = terrainMetricY(X, D, canyonX0, canyonX1) + 18;
          const maxH = Y - Y_SURF;
          const h = maxH * lerp(0.86, 1.02, hash(seed * 4.3));
          const ph = hash(seed * 5.7) * TAU;
          const rad = lerp(4.8, 9.2, hash(seed * 7.1)) * clamp(D / 2200, 0.78, 1.32);
          stInst.push(X, Y, D, rad);
          stMeta.push(h, ph, lerp(0.85, 1.18, hash(seed * 9.3)), seed);

          const blades = 20 + Math.floor(hash(seed * 11.7) * 8);
          for (let b = 0; b < blades; b++) {
            const frac = lerp(0.10, 0.99, Math.pow(b / (blades - 1), 0.85)); // denser near sunlit canopy!
            const bLen = lerp(175, 385, Math.sin(frac * Math.PI * 0.82) * 0.70 + 0.30 * hash(seed * 13.1 + b)) * clamp(D / 2350, 0.82, 1.25);
            const az = b * 2.39996 + ph; // golden-angle phyllotaxis!
            const wRatio = lerp(0.24, 0.36, hash(seed * 19.3 + b));
            const tiltPh = hash(seed * 23.7 + b) * TAU;
            bInst.push(X, Y, D, bLen);
            bMeta.push(frac, h, ph, az);
            bShape.push(wRatio, tiltPh);
          }
        }
      }
      this.stipeCount = stInst.length / 4;
      this.bladeCount = bInst.length / 4;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stipeInstBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(stInst), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stipeMetaBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(stMeta), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeInstBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(bInst), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeMetaBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(bMeta), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bladeShapeBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(bShape), gl.STATIC_DRAW);
    }

    _texFromImg(img, repeat = true) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      if (this.renderer.aniso) gl.texParameterf(gl.TEXTURE_2D, this.renderer.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      return t;
    }

    _blankTex(rgba) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    }

    async ensureAssets() {
      if (this.ready || this.loading || !this.renderer.gl2) return;
      this.loading = true;
      try {
        const loadImg = url => new Promise((res, rej) => {
          const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error(`load ${url}`)); im.src = url;
        });
        const [rockAlb, rockNR, sandAlb, sandNR, frond] = await Promise.all([
          loadImg("assets/env/kelp_rock_albedo.webp"),
          loadImg("assets/env/kelp_rock_nr.png"),
          loadImg("assets/env/kelp_sand_albedo.webp"),
          loadImg("assets/env/kelp_sand_nr.png"),
          loadImg("assets/env/kelp_frond_atlas.png"),
        ]);
        this.textures = {
          rockAlb: this._texFromImg(rockAlb, true),
          rockNR: this._texFromImg(rockNR, true),
          sandAlb: this._texFromImg(sandAlb, true),
          sandNR: this._texFromImg(sandNR, true),
          frond: this._texFromImg(frond, false),
        };
        const names = ["kelp_arch", "kelp_boulder_a", "kelp_spire"];
        await Promise.all(names.map(async name => {
          const res = await fetch(`assets/env/${name}.glb`);
          if (!res.ok) throw new Error(`missing ${name}.glb (${res.status})`);
          const glb = await window.ReefRenderer.parseGLB(await res.arrayBuffer());
          const gl = this.gl;
          const vCount = glb.position.length / 3;
          const data = new Float32Array(vCount * 8);
          for (let i = 0; i < vCount; i++) {
            data[i * 8 + 0] = glb.position[i * 3 + 0];
            data[i * 8 + 1] = glb.position[i * 3 + 1];
            data[i * 8 + 2] = glb.position[i * 3 + 2];
            data[i * 8 + 3] = glb.normal[i * 3 + 0];
            data[i * 8 + 4] = glb.normal[i * 3 + 1];
            data[i * 8 + 5] = glb.normal[i * 3 + 2];
            data[i * 8 + 6] = glb.uv[i * 2 + 0];
            data[i * 8 + 7] = glb.uv[i * 2 + 1];
          }
          const vao = gl.createVertexArray();
          gl.bindVertexArray(vao);
          const vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          const ebo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, glb.indices, gl.STATIC_DRAW);
          const a = this.programs.prop.a;
          gl.enableVertexAttribArray(a.aPos); gl.vertexAttribPointer(a.aPos, 3, gl.FLOAT, false, 32, 0);
          gl.enableVertexAttribArray(a.aNorm); gl.vertexAttribPointer(a.aNorm, 3, gl.FLOAT, false, 32, 12);
          gl.enableVertexAttribArray(a.aUv); gl.vertexAttribPointer(a.aUv, 2, gl.FLOAT, false, 32, 24);
          gl.bindVertexArray(null);
          this.props[name] = {
            vao,
            count: glb.indices.length,
            indexType: glb.indices.BYTES_PER_ELEMENT === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
            skin: glb.images.base ? this._texFromImg(glb.images.base, false) : this._blankTex([110, 110, 110, 255]),
            orm: glb.images.orm ? this._texFromImg(glb.images.orm, false) : this._blankTex([255, 180, 0, 255]),
            bump: glb.images.normal ? this._texFromImg(glb.images.normal, false) : this._blankTex([128, 128, 255, 255]),
          };
          for (const im of Object.values(glb.images)) im?.close();
        }));
        this.ready = true;
      } finally {
        this.loading = false;
      }
    }

    _syncCanyon() {
      const pic = this.renderer.layout?.picard;
      const x0 = pic ? pic.x : 3200;
      const x1 = pic ? pic.x + pic.w : 4400;
      const key = `${Math.round(x0)}_${Math.round(x1)}`;
      if (key !== this.canyonKey) this._buildWorldGeometry(x0, x1);
    }

    // Collect up to 24 active swimmers (mermaid, seals, salmon, suzuki, sharks, sardine ball centroids) for kelp wake parting!
    _updateSwimmers(fish) {
      const pos = this.swimmerPos, vel = this.swimmerVel;
      pos.fill(0); vel.fill(0);
      const priority = ["mermaid", "seal", "suzuki", "benizake", "sake", "sakuramasu", "nekozame", "harisenbon"];
      const list = [];
      let sardX = 0, sardY = 0, sardZ = 0, sardVx = 0, sardVy = 0, sardN = 0;
      for (const f of fish) {
        if (f.sp === "sardine") {
          sardX += f.x; sardY += f.y; sardZ += f.z; sardN++;
          continue;
        }
        const rank = priority.indexOf(f.sp);
        if (rank < 0) continue;
        list.push({ f, rank });
      }
      list.sort((a, b) => a.rank - b.rank);
      let idx = 0;
      if (sardN > 0 && idx < MAX_SWIMMERS) {
        const [X, Y, D] = simToMetric(sardX / sardN, sardY / sardN, sardZ / sardN);
        pos[idx * 4 + 0] = X; pos[idx * 4 + 1] = Y; pos[idx * 4 + 2] = D; pos[idx * 4 + 3] = 280;
        vel[idx * 4 + 0] = sardVx; vel[idx * 4 + 1] = sardVy; vel[idx * 4 + 2] = 0; vel[idx * 4 + 3] = 0.72;
        idx++;
      }
      for (const { f } of list) {
        if (idx >= MAX_SWIMMERS) break;
        const [X, Y, D] = simToMetric(f.x, f.y, f.z);
        const len = f.size * depthScale(f.z) * (D / FOCAL);
        pos[idx * 4 + 0] = X; pos[idx * 4 + 1] = Y; pos[idx * 4 + 2] = D; pos[idx * 4 + 3] = Math.max(95, len * 0.72);
        vel[idx * 4 + 0] = Math.cos(f.yaw) * 140 * (f.effort || 1);
        vel[idx * 4 + 1] = -Math.sin(f.pitch || 0) * 100;
        vel[idx * 4 + 2] = -Math.sin(f.yaw) * 100 * (f.effort || 1);
        vel[idx * 4 + 3] = 1.0;
        idx++;
      }
    }

    _commonUniforms(prog, cam3D, lightVP, t, shadowPass) {
      const gl = this.gl, sh = this.renderer.shared, u = prog.u;
      if (u.uView) gl.uniform4fv(u.uView, sh.uView);
      if (u.uCam3D) gl.uniform3fv(u.uCam3D, cam3D);
      if (u.uLightVP) gl.uniformMatrix4fv(u.uLightVP, false, lightVP);
      if (u.uShadowPass) gl.uniform1f(u.uShadowPass, shadowPass ? 1 : 0);
      if (u.uTime3D) gl.uniform1f(u.uTime3D, t);
      if (u.uScatter) gl.uniform3fv(u.uScatter, sh.uScatter);
      if (u.uSun) gl.uniform3fv(u.uSun, sh.uSun);
      if (u.uAmbient) gl.uniform3fv(u.uAmbient, sh.uAmbient);
      if (u.uGrade) gl.uniform3fv(u.uGrade, sh.uGrade);
      if (u.uSat) gl.uniform1f(u.uSat, sh.uSat);
      if (u.uCaustic) gl.uniform1f(u.uCaustic, sh.uCaustic);
      if (u.uMurk) gl.uniform1f(u.uMurk, sh.uMurk);
      if (u.uBio) gl.uniform1f(u.uBio, sh.uBio);
      if (u.uRay) gl.uniform3fv(u.uRay, this.renderer.look.ray);
      if (u.uVeil) gl.uniform1f(u.uVeil, sh.uVeil);
      if (u.uCausticPhase) gl.uniform4fv(u.uCausticPhase, sh.uCausticPhase);
      if (u.uCausticPhaseB) gl.uniform4fv(u.uCausticPhaseB, sh.uCausticPhaseB);
      if (u.uWebShift) gl.uniform4fv(u.uWebShift, sh.uWebShift);
      if (u.uRipple) gl.uniform4fv(u.uRipple, sh.uRipple);
      if (u.uSwimPos) gl.uniform4fv(u.uSwimPos, this.swimmerPos);
      if (u.uSwimVel) gl.uniform4fv(u.uSwimVel, this.swimmerVel);
      if (u.uShadowMap) {
        gl.activeTexture(gl.TEXTURE7);
        // Never bind shadowTex while it is attached to shadowFBO (WebGL2 feedback loop = GL_INVALID_OPERATION 1282)!
        gl.bindTexture(gl.TEXTURE_2D, shadowPass ? this.dummyShadowTex : this.shadowTex);
        gl.uniform1i(u.uShadowMap, 7);
      }
    }

    _drawProps(cam3D, lightVP, t, shadowPass) {
      const gl = this.gl, prog = this.programs.prop, u = prog.u;
      gl.useProgram(prog.p);
      this._commonUniforms(prog, cam3D, lightVP, t, shadowPass);
      if (!shadowPass) {
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.textures.rockAlb);
        gl.uniform1i(u.uRockAlb, 3);
      }
      gl.frontFace(gl.CCW);
      if (!shadowPass) gl.enable(gl.CULL_FACE);
      else gl.disable(gl.CULL_FACE);
      for (const name of Object.keys(this.props)) {
        const asset = this.props[name];
        const items = this.propInstances.filter(p => p.asset === name);
        if (!items.length) continue;
        gl.bindVertexArray(asset.vao);
        if (!shadowPass) {
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, asset.skin); gl.uniform1i(u.uSkin, 1);
          gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, asset.orm); gl.uniform1i(u.uOrm, 2);
          gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, asset.bump); gl.uniform1i(u.uBump, 5);
        }
        for (const it of items) {
          gl.uniform3fv(u.uPropPos, it.pos);
          gl.uniform3f(u.uPropScale, it.sx, it.sy, it.sz);
          gl.uniform1f(u.uPropYaw, it.yaw);
          if (u.uPropBaseY) gl.uniform1f(u.uPropBaseY, it.baseY);
          gl.drawElements(gl.TRIANGLES, asset.count, asset.indexType, 0);
        }
      }
      gl.bindVertexArray(null);
      gl.disable(gl.CULL_FACE);
    }

    _drawKelp(cam3D, lightVP, t, shadowPass) {
      const gl = this.gl;
      // 1. Tubular 3D stipes
      const sp = this.programs.stipe;
      gl.useProgram(sp.p);
      this._commonUniforms(sp, cam3D, lightVP, t, shadowPass);
      gl.bindVertexArray(this.stipeVAO);
      gl.disable(gl.CULL_FACE);
      gl.drawElementsInstanced(gl.TRIANGLES, this.stipeIdxCount, gl.UNSIGNED_SHORT, 0, this.stipeCount);
      gl.bindVertexArray(null);

      // 2. Corrugated translucent 3D kelp blades + gas bladders
      const bp = this.programs.blade;
      gl.useProgram(bp.p);
      this._commonUniforms(bp, cam3D, lightVP, t, shadowPass);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures.frond); gl.uniform1i(bp.u.uFrond, 1);
      gl.bindVertexArray(this.bladeVAO);
      gl.drawElementsInstanced(gl.TRIANGLES, this.bladeIdxCount, gl.UNSIGNED_SHORT, 0, this.bladeCount);
      gl.bindVertexArray(null);
    }

    // Main render entry called from ReefRenderer.draw(scene) when kelp 3D world is active.
    beginFrame(scene, cam3D) {
      const gl = this.gl, t = scene.time;
      this._syncCanyon();
      this._updateSwimmers(scene.fish);

      // Tight directional shadow frustum spanning visible scene + upstream kelp canopy margin
      const v = this.renderer.view;
      const cxWorld = v.x + v.w * 0.5;
      const center = [X0 + (cxWorld - X0) * 1.45, 760, 2900];
      const lightVP = makeLightVP(center, 2700, 2350, 2900);
      this.lightVP = lightVP;

      // Pass 1: 2048x2048 real 3D shadow map (rocks + kelp canopy + swimming fish/seal/mermaid!)
      // Unbind shadowTex from texture unit 7 first so zero feedback-loop GL error occurs.
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, this.dummyShadowTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
      gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      this._drawProps(cam3D, lightVP, t, true);
      this._drawKelp(cam3D, lightVP, t, true);
      this.renderer.drawBodiesShadow(scene.fish, lightVP);
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // Restore main viewport & unified full-range hardware Z-buffer
      gl.viewport(0, 0, this.renderer.canvas.width, this.renderer.canvas.height);
      gl.depthRange(0, 1);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);

      // Pass 2: Deep volumetric water dome (zero 2D photo!)
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      const dp = this.programs.dome;
      gl.useProgram(dp.p);
      this._commonUniforms(dp, cam3D, lightVP, t, false);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.enableVertexAttribArray(dp.a.aPos);
      gl.vertexAttribPointer(dp.a.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(dp.a.aPos);

      // Pass 3: Opaque 3D Polygon World (seabed terrain + Snell's-window wave ceiling + TRELLIS 2 props + 3D kelp forest)
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);

      // 3a. Displaced PBR triplanar seabed terrain mesh
      const tp = this.programs.terrain;
      gl.useProgram(tp.p);
      this._commonUniforms(tp, cam3D, lightVP, t, false);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures.rockAlb); gl.uniform1i(tp.u.uRockAlb, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures.rockNR);  gl.uniform1i(tp.u.uRockNR, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.textures.sandAlb); gl.uniform1i(tp.u.uSandAlb, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.textures.sandNR);  gl.uniform1i(tp.u.uSandNR, 3);
      gl.bindVertexArray(this.terrainVAO);
      gl.disable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, this.terrainCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);

      // 3b. Overhead 3D Gerstner ocean wave ceiling (Snell's window)
      const sfp = this.programs.surf;
      gl.useProgram(sfp.p);
      this._commonUniforms(sfp, cam3D, lightVP, t, false);
      gl.bindVertexArray(this.surfVAO);
      gl.drawElements(gl.TRIANGLES, this.surfCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);

      // 3c. TRELLIS 2 full-360 PBR rock arches, boulder ledges & sea-stacks
      this._drawProps(cam3D, lightVP, t, false);

      // 3d. Interactive 3D giant kelp stipes & corrugated blades (parting around swimming creatures!)
      this._drawKelp(cam3D, lightVP, t, false);

      // Ready for unified 3D creature pass inside exact same Z-buffer!
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    drawShafts(cam3D, t) {
      const gl = this.gl, shP = this.programs.shaft;
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(shP.p);
      this._commonUniforms(shP, cam3D, this.lightVP, t, false);
      gl.bindVertexArray(this.shaftVAO);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.shaftCount);
      gl.bindVertexArray(null);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(true);
      gl.disable(gl.DEPTH_TEST);
    }
  }

  KelpWorld3D.PROJECT_GLSL = PROJECT_GLSL;
  KelpWorld3D.WATER_OPTICS_GLSL = WATER_OPTICS_GLSL;
  KelpWorld3D.SHADOW_SAMPLE_GLSL = SHADOW_SAMPLE_GLSL;
  KelpWorld3D.simToMetric = simToMetric;
  KelpWorld3D.terrainMetricY = terrainMetricY;
  KelpWorld3D.depthScale = depthScale;
  KelpWorld3D.metricD = metricD;
  KelpWorld3D.FOCAL = FOCAL;
  KelpWorld3D.X0 = X0;
  KelpWorld3D.Y0 = Y0;
  KelpWorld3D.Y_SURF = Y_SURF;
  window.KelpWorld3D = KelpWorld3D;
})();
