// Pure Full-3D Polygon Underwater World Engine for Local Waters v5.0.0 (10 worlds: kelp, okiai, arctic,
// antarctic, churaumi, hakkeijima, kasai, kaiyukan, georgia, atlantis). Metric space: X right, Y DOWN, D away.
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
  const MAX_LAMPS = 20;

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

  // Height of a metric point back in simulation coordinates: the inverse of simToMetric at the same depth.
  const metricToSimY = (Y, D) => Y0 + (Y - Y0) * FOCAL / D;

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
  function makeLightVP(center, halfX, halfY, halfZ, sun = SUN_DIR) {
    const fwd = [-sun[0], -sun[1], -sun[2]]; // along sun rays (increasing = deeper in shadow)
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
    uniform vec3 uSunDir;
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
    // Crisp net of light on pale sand: the edges between drifting cells, two sizes crossing each other.
    float cells(vec2 p, float t) {
      vec2 i = floor(p), f = p - i;
      float a = 8.0, b = 8.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y)), o = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5453);
        o = g + 0.5 + 0.40 * sin(t + 6.2831 * o) - f;
        float d = dot(o, o);
        if (d < a) { b = a; a = d; } else if (d < b) b = d;
      }
      return sqrt(b) - sqrt(a);
    }
    float lightNet(vec2 w, float t) {
      w += 34.0 * sin(w.yx * 0.0105 + t * 0.55);
      float a = 1.0 - smoothstep(0.0, 0.20, cells(w * vec2(0.0052, 0.0046), t * 0.85)), b = 1.0 - smoothstep(0.0, 0.26, cells(w * 0.0083 + 7.3, -t * 1.05));
      return a * a * 0.80 + b * b * 0.42 + a * b * 0.75;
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
    uniform float uBio, uTime3D, uVeil, uHalo, uOpen;
    uniform vec3 uDomeDeep, uDomeMid, uDomeZen;
    void main() {
      vec2 rayXY = (vWorld - vec2(${X0.toFixed(1)} + uCam3D.x, ${Y0.toFixed(1)} + uCam3D.y)) / ${FOCAL.toFixed(1)};
      vec3 dir = normalize(vec3(rayXY.x, rayXY.y, 1.0));
      float up = clamp(-dir.y, -1.0, 1.0);
      vec3 sc = lin(uScatter), sn = lin(uSun), am = lin(uAmbient);
      // Volumetric ocean column: deep cobalt-emerald abyss below, luminous emerald-aqua cathedral water above.
      vec3 deepCol = sc * uDomeDeep;
      vec3 midCol = sc * uDomeMid + am * 0.05;
      vec3 zenithCol = sc * uDomeZen + sn * 0.16 + am * 0.20;
      vec3 col = mix(deepCol, midCol, smoothstep(-0.42, 0.04, up));
      col = mix(col, zenithCol, smoothstep(0.02, 0.52, up));
      // Subtle forward-scattered sun aureole through water from above-left.
      vec3 sunTo = normalize(uSunDir);
      float halo = pow(max(0.0, dot(dir, sunTo)), 5.0);
      float wide = pow(max(0.0, dot(dir, sunTo)), 1.8);
      col += (sn * 0.26 + am * 0.10) * (halo * 0.85 + wide * 0.28) * uHalo;
      // Subtle drifting deep-water silky density veins far behind the kelp forest.
      float v = 0.5 + 0.5 * sin(dir.x * 9.0 + uTime3D * 0.14 + sin(dir.y * 14.0 - uTime3D * 0.11));
      col *= 0.94 + 0.10 * v;
      // uOpen: worlds with a far horizon keep the water as bright as the haze in front of it, at night too.
      if (uBio > 0.0) col *= mix(mix(1.0, 0.62, uBio), 1.0, uOpen);
      col *= mix(lin(uGrade), vec3(1.0), uOpen);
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
    uniform float uCaustic, uMurk, uBio, uSat, uTime3D, uTwoScale, uRockScale, uCausticNet;
    uniform vec3 uRockTint, uSandTint;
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
      float s1 = 0.00145, s2 = 0.00047, r1 = s1 * uRockScale;
      vec3 rCol = mix(lin(triTex(uRockAlb, vPos3D, triW, r1).rgb), lin(triTex(uRockAlb, vPos3D + 317.0, triW, s2).rgb), 0.36 * uTwoScale) * uRockTint;
      vec3 sCol = mix(lin(triTex(uSandAlb, vPos3D, triW, s1 * 1.15).rgb), lin(triTex(uSandAlb, vPos3D + 193.0, triW, s2 * 1.2).rgb), 0.34) * uSandTint;
      vec4 rNR = mix(triTex(uRockNR, vPos3D, triW, r1), triTex(uRockNR, vPos3D + 317.0, triW, s2), 0.35 * uTwoScale);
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

      vec3 L = normalize(uSunDir);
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
      if (uCausticNet > 0.0 && lit > 0.0 && vPos3D.z < 6200.0) cNet += uCausticNet * lightNet(vPos3D.xz + N.xz * 30.0, uTime3D);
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
    uniform vec3 uPropTint;
    uniform vec4 uPropCoat;    // crust of another rock over the scanned one, and how much of it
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
      albedo *= uPropTint;
      albedo = mix(albedo, uPropCoat.rgb * (0.30 + 3.4 * dot(micro, vec3(0.30, 0.55, 0.15)) + 1.5 * mLum), uPropCoat.a);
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

      vec3 L = normalize(uSunDir);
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
      vec3 L = normalize(uSunDir);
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
      vec3 L = normalize(uSunDir);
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
    uniform float uTime3D, uWaveAmp;
    uniform vec4 uRipple[4];
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec2 vWorld;
    float waveH(vec2 p) {
      float t = uTime3D;
      float h = sin(p.x * 0.0028 + p.y * 0.0014 - t * 1.35) * 44.0
              + sin(p.x * 0.0056 - p.y * 0.0037 - t * 1.85 + 1.2) * 26.0
              + sin(p.x * 0.0112 + p.y * 0.0081 + t * 2.45 + 0.5) * 12.0;
      h *= uWaveAmp;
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
    uniform float uMurk, uBio, uTime3D, uCanopy, uSarashi, uSkyGlow;
    uniform vec3 uLampCol;
    uniform vec4 uLamp[${MAX_LAMPS}]; // x, D, radius, gain of each lamp hung over the surface
    uniform int uLampCount;
    uniform sampler2D uNoise;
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
      vec3 tir = mix(sc * 1.35 + am * 0.14, vec3(0.18, 0.15, 0.04) * (0.6 + 0.7 * sn), kelpCanopy * 0.45 * uCanopy);
      // Silver crest sparkle along steep facets facing sun
      vec3 L = normalize(uSunDir);
      float crest = pow(max(0.0, dot(reflect(-toEye, N), -L)), 12.0);
      vec3 col = mix(tir, skyLight, snell) + sn * vec3(0.88, 0.98, 1.0) * (crest * 0.65 + cNet * 0.14);
      col += (sc * 1.5 + am * 0.55 + sn * 0.30) * uSkyGlow * (0.72 + 0.40 * cNet);
      // Aquarium lamps seen through the rippling surface.
      for (int i = 0; i < ${MAX_LAMPS}; i++) {
        if (i >= uLampCount) break;
        vec2 d = (vPos3D.xz + N.xz * 420.0 - uLamp[i].xy) / uLamp[i].z;
        float q = dot(d, d);
        col += uLampCol * sn * uLamp[i].w * (1.9 * exp(-q * 5.0) + 0.34 * exp(-q * 0.8));
      }
      // サラシ: churning whitewater streaming off the rocks across the underside of the surface.
      if (uSarashi > 0.0) {
        vec2 q = vPos3D.xz * vec2(0.00042, 0.00034);
        vec4 n1 = texture2D(uNoise, q + vec2(uTime3D * 0.021, -uTime3D * 0.013));
        vec4 n2 = texture2D(uNoise, q * 2.7 + (n1.rg - 0.5) * 0.34 - vec2(uTime3D * 0.034, 0.0));
        float f = smoothstep(0.80 - 0.52 * uSarashi, 1.02 - 0.40 * uSarashi, n1.r * 0.62 + n2.g * 0.52);
        float lace = 0.62 + 0.38 * smoothstep(0.34, 0.72, n2.r);
        col = mix(col, (am * 0.62 + sn * 0.62) * lace, f * min(1.0, 0.35 + uSarashi) * 0.94);
      }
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
    uniform vec3 uShaftDir;    // direction the light travels
    uniform vec4 uShaftCfg;    // width at the top, extra width at the bottom, length, lean towards the middle
    varying vec2 vUv;
    varying vec3 vPos3D;
    varying vec2 vWorld;
    varying vec4 vShadow;
    void main() {
      float w = aShaft.z;
      vec3 top = vec3(aShaft.x, Y_SURF_3D, aShaft.y);
      // Slant along light ray (-SUN_DIR) downward into ocean!
      vec3 rayDir = normalize(uShaftDir + vec3((X0_3D - aShaft.x) * uShaftCfg.w, 0.0, 0.0));
      float len = uShaftCfg.z;
      vec3 P = top + rayDir * (aQuad.y * len) + vec3(aQuad.x * w * (uShaftCfg.x + aQuad.y * uShaftCfg.y), 0.0, 0.0);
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
    uniform vec3 uCam3D, uRay, uShaftTint;
    uniform float uTime3D, uShaftCone;
    void main() {
      float edgeX = sin(vUv.x * 3.14159);
      float ribbon = 0.55 + 0.45 * sin(vUv.x * 16.0 + uTime3D * 0.45 + vPos3D.z * 0.004);
      float fall = smoothstep(0.0, 0.08, vUv.y) * exp(-vUv.y * 2.15) * smoothstep(1.0, 0.65, vUv.y);
      float flicker = 0.72 + 0.28 * sin(uTime3D * 0.8 + vPos3D.x * 0.003);
      float sh = sampleShadow3D(vShadow);
      float a = edgeX * edgeX * ribbon * fall * flicker * 0.82 * mix(0.22, 1.0, sh);
      a *= mix(1.0, 0.80 + 0.20 * smoothstep(0.0, 0.5, vUv.y), uShaftCone);
      vec3 c = uRay * uShaftTint * a * 1.45;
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

  // ================================================================ v5: shared material pass of the built worlds
  // Procedural architecture, ice, masonry and coral. Every vertex carries its own tint; the batch picks the texture.
  const MESH_VS = `
    layout(location = 0) in vec3 aPos;
    layout(location = 1) in vec3 aNorm;
    layout(location = 2) in vec4 aCol;    // linear tint, a: 0 textured .. 1 painted over the texture .. 2 smooth paint
    layout(location = 3) in vec2 aFx;     // glow, gloss
    uniform vec4 uView;
    uniform mat4 uLightVP;
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec4 vCol;
    varying vec2 vFx;
    varying vec4 vShadow;
    varying vec2 vWorld;
    ${PROJECT_GLSL}
    void main() {
      vPos3D = aPos;
      vNormal = aNorm;
      vCol = aCol;
      vFx = aFx;
      vShadow = uLightVP * vec4(aPos, 1.0);
      float dZ;
      gl_Position = project3D(aPos, uView, vWorld, dZ);
    }
  `;

  const MESH_SHADOW_VS = `
    layout(location = 0) in vec3 aPos;
    uniform mat4 uLightVP;
    void main() { gl_Position = uLightVP * vec4(aPos, 1.0); }
  `;
  const MESH_SHADOW_FS = `void main() { OUT = vec4(1.0); }`;

  const MESH_FS = COMMON + CAUSTIC + SHADOW_SAMPLE_GLSL + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec4 vCol;
    varying vec2 vFx;
    varying vec4 vShadow;
    varying vec2 vWorld;
    uniform vec4 uWebShift;
    uniform vec3 uScatter, uSun, uAmbient, uGrade, uIceDeep, uIceGlow, uDomeDeep, uDomeMid, uDomeZen;
    uniform float uCaustic, uMurk, uBio, uSat, uTime3D, uTexScale, uIce, uCausticNet;
    uniform sampler2D uAlb, uNR;
    ${WATER_OPTICS_GLSL}
    // Projected so that masonry courses stay level on every upright face.
    vec4 tri(sampler2D tex, vec3 P, vec3 w) {
      return texture2D(tex, P.zy) * w.x + texture2D(tex, P.xz) * w.y + texture2D(tex, P.xy) * w.z;
    }
    void main() {
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 V = normalize(eye - vPos3D);
      // Built meshes are wound either way: the true facet decides which side is being looked at.
      vec3 facet = cross(dFdx(vPos3D), dFdy(vPos3D));
      if (dot(facet, V) < 0.0) facet = -facet;
      vec3 N0 = normalize(vNormal);
      if (dot(N0, facet) < 0.0) N0 = -N0;

      vec3 w = pow(abs(N0), vec3(4.0));
      w /= max(0.0001, w.x + w.y + w.z);
      vec3 T = vPos3D * uTexScale;
      vec3 tex = lin(tri(uAlb, T, w).rgb);
      vec4 nr = tri(uNR, T, w);
      float smoothPaint = clamp(vCol.a - 1.0, 0.0, 1.0), paint = min(1.0, vCol.a);
      float lum = dot(tex, vec3(0.30, 0.55, 0.15));
      vec3 albedo = mix(tex * vCol.rgb * 2.0, vCol.rgb * mix(0.55 + 2.4 * lum, 1.0, smoothPaint), paint);
      albedo = mix(vec3(dot(albedo, vec3(0.30, 0.55, 0.15))), albedo, uSat);
      if (uIce > 0.5) albedo = mix(albedo, vCol.rgb * vec3(0.56, 0.78, 0.90), 0.62);      // the picture only marbles it
      vec3 pert = (nr.rgb * 2.0 - 1.0) * (1.0 - 0.45 * uIce);
      vec3 N = normalize(N0 + (vec3(pert.x, pert.y, 0.0) * w.z + vec3(pert.x, 0.0, pert.y) * w.y + vec3(0.0, pert.y, pert.x) * w.x)
                              * 0.62 * (1.0 - smoothPaint));
      float rough = mix(clamp(nr.a, 0.24, 0.95), 0.38, smoothPaint) * (1.0 - 0.55 * vFx.y);

      vec3 L = normalize(uSunDir);
      // These meshes cast and receive: faces that graze the light need more room, or they shade themselves in stripes.
      float sh = sampleShadow3D(vShadow - vec4(0.0, 0.0, 0.0022 + 0.018 * (1.0 - abs(dot(N0, L))), 0.0));
      float nd = dot(N, L);
      float wrap = clamp(nd * 0.62 + 0.38, 0.0, 1.0);
      float sky = clamp(-N.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 wCol = water3D(vPos3D, uScatter, uSun, uAmbient);
      vec3 tint = mix(vec3(1.0), wCol / max(max(wCol.r, wCol.g), max(wCol.b, 0.002)), 0.22) * 1.08;
      vec3 sun = lin(uSun) * tint, amb = lin(uAmbient) * tint;
      vec3 col = albedo * (amb * mix(0.24, 0.66, sky) + sun * wrap * 0.82 * mix(0.18, 1.0, sh));

      float cNet = caustics(vPos3D.xz * vec2(0.92, 0.78) + N.xz * 22.0 + vPos3D.y * vec2(0.20, 0.12), uWebShift);
      if (uCausticNet > 0.0 && sh > 0.0 && nd > 0.0 && vPos3D.z < 5200.0) cNet += uCausticNet * lightNet(vPos3D.xz + vPos3D.y * vec2(0.30, 0.42), uTime3D);
      float lit = smoothstep(0.04, 0.74, -N.y) * sh;
      col += (albedo * 1.15 + 0.012) * sun * cNet * (lit + 0.16 * sh * (1.0 - abs(N.y))) * uCaustic * 0.85;

      float facing = clamp(dot(N, V), 0.0, 1.0);
      if (uIce > 0.5) {
        // Daylight soaked up by the berg comes back out blue: palest near the surface and at thin edges, sapphire below.
        float depth = clamp((vPos3D.y - Y_SURF_3D) / 1500.0 + (tex.b - 0.55) * 0.34, 0.0, 1.0);
        vec3 body = mix(uIceGlow, uIceDeep, smoothstep(0.04, 0.92, depth));
        float thin = pow(1.0 - facing, 1.6);
        vec3 inside = body * (amb * 0.62 + sun * (0.20 + 0.34 * wrap + 0.90 * thin) * mix(0.50, 1.0, sh)) * (0.62 + 0.30 * tex.g);
        col = col * 0.46 * vCol.rgb + inside * mix(vec3(1.0), vCol.rgb, 0.75);
      }

      vec3 H = normalize(L + V);
      col += sun * pow(max(0.0, dot(N, H)), mix(10.0, 70.0, 1.0 - rough)) * mix(0.03, 0.30, 1.0 - rough) * sh;
      col += (wCol * 1.1 + amb * 0.12) * pow(1.0 - facing, 3.4) * mix(0.14, 0.40, vFx.y) * (0.35 + 0.65 * sky);
      col = col / (1.0 + col * 0.28);
      if (uBio > 0.0) col += vec3(0.03, 0.30, 0.38) * uBio * 0.22 * paint * (1.0 - smoothPaint) * (0.5 + 0.5 * sin(uTime3D * 0.9 + vPos3D.x * 0.01));

      // What shines by itself keeps shining when the day is graded down to night.
      col = col * lin(uGrade) + vCol.rgb * vFx.x * mix(lin(uGrade), vec3(1.0), 0.40);
      col = submerge3D(col, vPos3D, uScatter, uSun, uAmbient, uMurk);
      // The farthest walls dissolve into the open water drawn behind them.
      float up = -(vPos3D.y - eye.y) / length(vPos3D - eye);
      vec3 sc = lin(uScatter), am = lin(uAmbient);
      vec3 beyond = mix(mix(sc * uDomeDeep, sc * uDomeMid + am * 0.05, smoothstep(-0.42, 0.04, up)), sc * uDomeZen + lin(uSun) * 0.16 + am * 0.20, smoothstep(0.02, 0.52, up));
      col = mix(col, beyond, smoothstep(5200.0, 8100.0, vPos3D.z));
      OUT = vec4(disp(col), 1.0);
    }
  `;

  // Acrylic: drawn after the animals, so whatever swims behind the tunnel is seen through it.
  const GLASS_FS = COMMON + `
    varying vec3 vPos3D;
    varying vec3 vNormal;
    varying vec4 vCol;
    varying vec2 vFx;
    varying vec4 vShadow;
    varying vec2 vWorld;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uMurk, uTime3D;
    uniform sampler2D uNoise;
    ${WATER_OPTICS_GLSL}
    void main() {
      vec3 eye = vec3(X0_3D + uCam3D.x, Y0_3D + uCam3D.y, uCam3D.z);
      vec3 V = normalize(eye - vPos3D), N = normalize(vNormal);
      if (dot(N, V) < 0.0) N = -N;
      float nv = clamp(dot(N, V), 0.0, 1.0);
      float fres = 0.05 + 0.95 * pow(1.0 - nv, 3.6);
      vec3 R = reflect(-V, N);
      vec3 sc = lin(uScatter), sn = lin(uSun), am = lin(uAmbient);
      // The tank mirrored in the curve: lamps overhead, blue water at the side.
      float up = clamp(-R.y, 0.0, 1.0);
      float ripple = texture2D(uNoise, vPos3D.xz * 0.0011 + vec2(uTime3D * 0.03, uTime3D * 0.019)).r;
      vec3 mirror = mix(sc * 1.3, am * 0.62 + sn * 0.30, smoothstep(0.10, 0.95, up)) + sn * smoothstep(0.52, 0.80, ripple) * smoothstep(0.55, 1.0, up) * 0.65;
      float spec = pow(max(0.0, dot(R, normalize(uSunDir))), 46.0);
      vec3 col = mirror * (0.35 + 0.65 * fres) + sn * spec * 1.3;
      float a = clamp(0.08 + 0.66 * fres + 0.60 * spec + 0.14 * smoothstep(0.6, 1.0, up) + 0.55 * vFx.x, 0.0, 0.86) * vCol.a;
      col = col * lin(uGrade) + vCol.rgb * vFx.x * mix(lin(uGrade), vec3(1.0), 0.40);
      col = submerge3D(col, vPos3D, uScatter, uSun, uAmbient, uMurk);
      OUT = vec4(disp(col) * a, a);
    }
  `;

  // サラシ: soft, sunlit clouds of entrained air rolling down from the breaking swell.
  const FOAM_VS = PROJECT_GLSL + `
    layout(location = 0) in vec2 aQuad;
    layout(location = 1) in vec4 aPuff;   // centre X, Y, D, size
    layout(location = 2) in vec4 aPuffB;  // phase, turning speed, swirl radius, depth it is carried down
    uniform vec4 uView;
    uniform float uTime3D, uSarashi;
    varying vec2 vUv;
    varying vec3 vPos3D;
    varying vec2 vWorld;
    varying vec2 vSeed;
    void main() {
      float a = aPuffB.x + uTime3D * aPuffB.y;
      float surge = 0.5 + 0.5 * sin(uTime3D * 0.62 + aPuff.x * 0.0013);
      vec3 P = aPuff.xyz + vec3(cos(a) * aPuffB.z, sin(a * 1.3) * aPuffB.z * 0.22, sin(a) * aPuffB.z * 0.62);
      P.y += aPuffB.w * (0.25 + 0.75 * uSarashi) * (0.55 + 0.45 * surge);
      P.xy += aQuad * aPuff.w * (0.60 + 0.52 * uSarashi) * (0.90 + 0.16 * surge);
      vPos3D = P;
      vUv = aQuad;
      vSeed = vec2(aPuffB.x, fract(aPuffB.x * 7.31));
      float dZ;
      gl_Position = project3D(P, uView, vWorld, dZ);
    }
  `;
  const FOAM_FS = COMMON + `
    varying vec2 vUv;
    varying vec3 vPos3D;
    varying vec2 vWorld;
    varying vec2 vSeed;
    uniform vec3 uScatter, uSun, uAmbient, uGrade;
    uniform float uMurk, uBio, uTime3D, uSarashi;
    uniform sampler2D uNoise;
    ${WATER_OPTICS_GLSL}
    void main() {
      float r = length(vUv);
      if (r > 1.0) discard;
      vec2 q = vUv * 0.27 + vSeed;
      vec4 n1 = texture2D(uNoise, q + vec2(uTime3D * 0.011, -uTime3D * 0.024));
      vec4 n2 = texture2D(uNoise, q * 2.4 + (n1.rg - 0.5) * 0.30 - vec2(0.0, uTime3D * 0.041));
      float n = n1.r * 0.62 + n2.g * 0.38;
      float dens = 1.0 - smoothstep(0.10, 0.92, r + (0.5 - n) * 1.75);
      float light = clamp(0.56 - vUv.y * 0.42 + (n2.r - 0.5) * 0.85, 0.0, 1.0);
      vec3 sn = lin(uSun), am = lin(uAmbient), sc = lin(uScatter);
      vec3 col = mix(sc * 1.9 + am * 0.26, am * 0.72 + sn * 0.72, light);
      if (uBio > 0.0) col = mix(col, vec3(0.03, 0.42, 0.55), uBio * 0.35);
      float a = dens * (0.24 + 0.72 * uSarashi) * (1.0 - smoothstep(0.70, 1.0, r));
      col = submerge3D(col * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk * 0.80);
      OUT = vec4(disp(col) * a, a);
    }
  `;

  // ================================================================ v5: mesh builder
  const vnoise = (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const f = x - X, g = y - Y, h = z - Z;
    const u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g), w = h * h * (3 - 2 * h);
    const at = (i, j, k) => {
      let n = Math.imul(X + i, 374761393) ^ Math.imul(Y + j, 668265263) ^ Math.imul(Z + k, 1274126177);
      n = Math.imul(n ^ (n >>> 13), 1103515245);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    };
    return lerp(lerp(lerp(at(0, 0, 0), at(1, 0, 0), u), lerp(at(0, 1, 0), at(1, 1, 0), u), v),
                lerp(lerp(at(0, 0, 1), at(1, 0, 1), u), lerp(at(0, 1, 1), at(1, 1, 1), u), v), w);
  };
  const fbm = (x, y, z, oct = 4) => {
    let s = 0, a = 0.5, n = 0;
    for (let i = 0; i < oct; i++) { s += vnoise(x, y, z) * a; n += a; a *= 0.5; x = x * 2.03 + 17.1; y = y * 2.03 + 5.7; z = z * 2.03 + 9.3; }
    return s / n;           // 0 .. 1
  };
  const ridged = (x, y, z, oct = 4) => {
    let s = 0, a = 0.5, n = 0;
    for (let i = 0; i < oct; i++) { s += (1 - Math.abs(vnoise(x, y, z) * 2 - 1)) * a; n += a; a *= 0.5; x = x * 2.1 + 3.1; y = y * 2.1 + 11.9; z = z * 2.1 + 7.7; }
    return s / n;
  };
  // Metric X or Y of what is seen at world position w when it stands at distance D.
  const atX = (wx, D) => X0 + (wx - X0) * D / FOCAL;
  const add3 = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const turner = (yaw = 0, pitch = 0, roll = 0) => {
    const [a, b, c, d, e, f] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
    return ([x, y, z]) => {
      [x, y] = [x * e - y * f, x * f + y * e];
      [y, z] = [y * c - z * d, y * d + z * c];
      return [x * a + z * b, y, z * a - x * b];
    };
  };

  const MESH_FLOATS = 12;
  class MeshBuilder {
    constructor() { this.batches = new Map(); }
    _batch(mat) {
      if (!this.batches.has(mat)) this.batches.set(mat, { v: [], i: [] });
      return this.batches.get(mat);
    }
    // A sheet of nu x nv cells. pos(u, v) places it, col is a tint or a function of (u, v, point).
    surf(mat, nu, nv, pos, col, glow = 0, gloss = 0, wrap = false) {
      const b = this._batch(mat), base = b.v.length / MESH_FLOATS, w = nu + 1, P = new Array(w * (nv + 1));
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P[j * w + i] = pos(i / nu, j / nv);
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        const p = P[j * w + i];
        const l = P[j * w + (i > 0 ? i - 1 : wrap ? nu - 1 : 0)], r = P[j * w + (i < nu ? i + 1 : wrap ? 1 : nu)];
        const t = P[Math.max(0, j - 1) * w + i], d = P[Math.min(nv, j + 1) * w + i];
        let n = cross3([r[0] - l[0], r[1] - l[1], r[2] - l[2]], [d[0] - t[0], d[1] - t[1], d[2] - t[2]]);
        const len = Math.hypot(n[0], n[1], n[2]);
        n = len > 1e-6 ? [n[0] / len, n[1] / len, n[2] / len] : [0, -1, 0];
        const c = typeof col === "function" ? col(i / nu, j / nv, p, n) : col;
        b.v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], c[3] ?? 0, typeof glow === "function" ? glow(i / nu, j / nv, p) : glow, gloss);
      }
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const a = base + j * w + i;
        b.i.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      }
    }
    // A block about c. warp moves its corners, for hewn stone and broken ice.
    box(mat, c, half, col, turn = null, glow = 0, gloss = 0, warp = null) {
      const faces = [[0, 1, 2, 1], [0, 1, 2, -1], [1, 2, 0, 1], [1, 2, 0, -1], [2, 0, 1, 1], [2, 0, 1, -1]];
      for (const [a, e, n, s] of faces) {
        this.surf(mat, 1, 1, (u, v) => {
          let p = [0, 0, 0];
          p[a] = (u * 2 - 1) * half[a]; p[e] = (v * 2 - 1) * half[e]; p[n] = s * half[n];
          if (warp) p = warp(p);
          if (turn) p = turn(p);
          return add3(c, p);
        }, col, glow, gloss);
      }
    }
    // Round section carried along a line of points.
    tube(mat, pts, radius, sides, col, glow = 0, gloss = 0) {
      const n = pts.length - 1;
      const frame = pts.map((p, i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n, i + 1)];
        const t = norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
        const s = norm3(cross3(t, Math.abs(t[1]) > 0.94 ? [0, 0, 1] : [0, 1, 0]));
        return [s, cross3(s, t)];
      });
      this.surf(mat, sides, n, (u, v) => {
        const i = Math.round(v * n), [s, q] = frame[i], a = u * TAU, r = typeof radius === "function" ? radius(v, a, pts[i]) : radius;
        return add3(add3(pts[i], s, Math.cos(a) * r), q, Math.sin(a) * r);
      }, col, glow, gloss, true);
    }
    // Turned profile: prof(v) = [radius, height above foot]; shape bends the radius with the angle.
    lathe(mat, foot, prof, nu, nv, col, { turn = null, shape = null, glow = 0, gloss = 0 } = {}) {
      this.surf(mat, nu, nv, (u, v) => {
        const a = u * TAU, [r, h] = prof(v, a), k = shape ? shape(a, v) : 1;
        let p = [Math.cos(a) * r * k, -h, Math.sin(a) * r * k];
        if (turn) p = turn(p);
        return add3(foot, p);
      }, col, glow, gloss, true);
    }
    ball(mat, c, r, nu, nv, col, { shape = null, turn = null, glow = 0, gloss = 0 } = {}) {
      this.surf(mat, nu, nv, (u, v) => {
        const a = u * TAU, b = v * Math.PI, d = [Math.cos(a) * Math.sin(b), -Math.cos(b), Math.sin(a) * Math.sin(b)];
        const k = shape ? shape(d) : 1;
        let p = [d[0] * r[0] * k, d[1] * r[1] * k, d[2] * r[2] * k];
        if (turn) p = turn(p);
        return add3(c, p);
      }, col, glow, gloss, true);
    }
    // Someone standing at the window, 1.7 m or so. Small in the picture, but it gives the tank its size.
    person(mat, foot, h, col, glow = 0, seed = 1) {
      const c = [...col, 2], turn = turner(lerp(-0.9, 0.9, hash(seed))), stride = lerp(-0.05, 0.05, hash(seed * 2.3)), point = hash(seed * 3.7) > 0.78;
      const at = (x, y, z = 0) => add3(foot, turn([x * h, -y * h, z * h]));
      for (const s of [-1, 1]) {
        this.tube(mat, [at(s * 0.052 + stride * s, 0), at(s * 0.054, 0.26), at(s * 0.046, 0.50)], v => h * lerp(0.030, 0.052, v), 6, c, glow);
        const up = point && s > 0;
        this.tube(mat, [at(s * 0.078, 0.815), at(s * 0.104, 0.77), at(s * (up ? 0.17 : 0.118), up ? 0.70 : 0.62), at(s * (up ? 0.25 : 0.104), up ? 0.84 : 0.46, -0.03)], v => h * lerp(0.030, 0.020, v), 5, c, glow);
      }
      this.tube(mat, [0.44, 0.50, 0.60, 0.72, 0.79, 0.83, 0.86, 0.90].map(y => at(0, y)), (v, a) => h * [0.066, 0.082, 0.072, 0.088, 0.094, 0.058, 0.032, 0.032][Math.round(v * 7)] * (1 - 0.34 * Math.abs(Math.sin(a))), 10, c, glow);
      this.ball(mat, at(0, 0.935), [h * 0.052, h * 0.068, h * 0.058], 9, 7, c, { glow });
    }
  }

  // ---------------------------------------------------------------- parts shared by several worlds
  // The foot of every world: slopes away from the lens and drops where picard's tall picture needs it.
  function floorBase(X, D, c0, c1) {
    const px = X0 + (X - X0) * FOCAL / Math.max(1200, D);
    const inC = smoothstep(c0 - 640, c0 + 180, px) * (1 - smoothstep(c1 - 180, c1 + 640, px));
    return 1365 + 0.140 * (D - 1468) + 205 * inC * Math.exp(-Math.max(0, D - 1468) / 2300);
  }
  const seenX = (X, D) => X0 + (X - X0) * FOCAL / Math.max(1200, D);
  const swell = (X, D) => Math.sin(X * 0.00145 + D * 0.00110) * Math.cos(X * 0.00092 - D * 0.00135);
  const chop = (X, D) => Math.sin(X * 0.00340 - D * 0.00290 + 1.4) * Math.cos(X * 0.00260 + D * 0.00220 - 0.7);
  const grit = (X, D) => Math.sin(X * 0.00790 + D * 0.00680 + 2.3);
  // Turns a slope into ledges of the given height; the tread is flat, the riser rounded.
  const ledges = (h, step, riser = 0.42) => {
    const q = h / step, i = Math.floor(q);
    return (i + smoothstep(1 - riser, 1, q - i)) * step;
  };
  const inside = (x, a, b, soft) => smoothstep(a - soft, a + soft, x) * (1 - smoothstep(b - soft, b + soft, x));

  // Curved viewing gallery: solid wall above and below, glowing acrylic between mullions, and the crowd in front of it.
  function gallery(g, { path, panes, top, bottom, wall, glow, glowTop = null, power = 0.55, mullion = 34, crowd = 0, floorAt, crowdTint = [0.006, 0.010, 0.016], height = 300, lip = null }) {
    const m = g.m, seg = panes * 4;
    const tangent = t => { const a = path(Math.max(0, t - 0.004)), b = path(Math.min(1, t + 0.004)); return Math.atan2(-(b[1] - a[1]), b[0] - a[0]); };
    const sheet = (y0, y1, off, nv, col, gl, gs) => m.surf("rock~", seg, nv, (u, v) => {
      const p = path(u);
      return [p[0], lerp(typeof y0 === "function" ? y0(p) : y0, typeof y1 === "function" ? y1(p) : y1, v), p[1] + off];
    }, col, gl, gs);
    sheet(-520, top, -60, 4, [...wall, 1.6], 0, 0.1);
    sheet(bottom, p => floorAt(p[0], p[1]) + 140, -60, 3, [...wall, 1.5], 0, 0.1);
    sheet(top - 20, bottom + 20, 30, 8, (u, v) => {
      const c = glowTop ? glow.map((q, i) => lerp(glowTop[i], q, v * v)) : glow;
      return [...c, 2];
    }, (u, v) => power * (0.72 + 0.28 * Math.sin(u * panes * Math.PI) ** 2), 0.5);
    for (let i = 0; i <= panes; i++) {
      const p = path(i / panes), turn = turner(tangent(i / panes));
      m.box("rock~", [p[0], (top + bottom) / 2, p[1] - 60], [mullion, (bottom - top) / 2 + 30, 46], [...wall.map(c => c * 0.8), 2], turn, 0, 0.25);
    }
    for (const y of [top, bottom]) m.tube("rock~", Array.from({ length: seg + 1 }, (_, i) => { const p = path(i / seg); return [p[0], y, p[1] - 74]; }), 26, 6, [...(lip || wall.map(c => c * 1.5)), 2], 0, 0.4);
    for (let i = 0; i < crowd; i++) {
      const t = (i + 0.2 + 0.6 * hash(i * 3.7 + panes)) / crowd, p = path(t), h = height * lerp(0.62, 1.04, hash(i * 9.1 + 2));
      m.person("rock~", [p[0], bottom + 18, p[1] + 8 - 20 * hash(i * 5.5)], h, crowdTint, 0, i * 1.7 + panes);
    }
  }

  // Acrylic walk-through tube: glass, steel ribs, glowing deck, handrails, visitors, and cradles down to the floor.
  function tunnel(g, { path, n = 72, R, ribs, steel, deck, strip, warm, treads = 0, people = 0, cradle = null, skirt = true, ribSize = 15, flat = 1 }) {
    const m = g.m;
    const frames = Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n, a = path(Math.max(0, t - 0.5 / n)), b = path(Math.min(1, t + 0.5 / n)), c = path(t);
      const T = norm3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const side = norm3(cross3(T, [0, -1, 0]));
      return { c, T, side, up: cross3(side, T) };
    });
    for (const f of frames) if (f.up[1] > 0) { f.up = f.up.map(q => -q); }
    const at = (t, s, h) => {
      const x = clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(x)), k = x - i, A = frames[i], B = frames[i + 1];
      const o = q => lerp(A.c[q], B.c[q], k) + lerp(A.side[q], B.side[q], k) * s * R + lerp(A.up[q], B.up[q], k) * h * R * flat;
      return [o(0), o(1), o(2)];
    };
    const lo = -0.42, a0 = Math.asin(lo), a1 = Math.PI - a0, half = Math.cos(a0);
    m.surf("glass", n, 20, (u, v) => { const a = lerp(a0, a1, v); return at(u, Math.cos(a), Math.sin(a)); }, [...warm, 1], (u, v) => strip * 0.34 * (0.16 + Math.abs(v * 2 - 1) ** 3));
    for (let i = 0; i <= ribs; i++) {
      const t = i / ribs, dt = ribSize / (R * 9);
      m.surf("rock", 5, 34, (u, v) => {
        const a = lerp(a0, a1, v), q = u * TAU, r = 1.015 + Math.sin(q) * ribSize / R * 0.9;
        return at(clamp(t + Math.cos(q) * dt * 0.28, 0, 1), Math.cos(a) * r, Math.sin(a) * r);
      }, [...steel, 2], 0, 0.75);
    }
    // deck, its glowing edges, handrails, and the dark trough below
    m.surf("rock", n, 6, (u, v) => {
      return at(u, (v * 2 - 1) * half, lo + 0.02);
    }, (u, v) => { const mid = Math.abs(v * 2 - 1) < 0.42; return [...(mid ? deck : deck.map(c => c * 1.5)), 2]; }, (u, v) => (Math.abs(v * 2 - 1) < 0.42 ? strip * 0.32 : strip * 0.55), 0.3);
    if (skirt) m.surf("rock", n, 10, (u, v) => { const a = lerp(a0, -Math.PI - a0, v); return at(u, Math.cos(a) * 1.02, lo + (Math.sin(a) - lo) * 0.46); }, (u, v) => { const k = 0.34 + 0.30 * Math.abs(v * 2 - 1); return [...steel.map(c => c * k), 2]; }, 0, 0.5);
    if (skirt) for (const s of [-0.34, 0.34]) m.tube("rock", Array.from({ length: n + 1 }, (_, i) => at(i / n, s, lo - 0.262)), R * 0.020, 5, [...warm, 2], strip * 1.5);
    for (const s of [-1, 1]) {
      m.tube("rock", Array.from({ length: n + 1 }, (_, i) => at(i / n, s * half * 0.97, lo + 0.05)), R * 0.020, 6, [...warm, 2], strip * 1.35);
      m.tube("rock", Array.from({ length: n + 1 }, (_, i) => at(i / n, s * half * 1.03, lo)), R * 0.055, 8, [...steel, 2], 0, 0.7);
      m.tube("rock", Array.from({ length: n + 1 }, (_, i) => at(i / n, s * 0.52, lo + 0.36)), R * 0.018, 5, [0.05, 0.05, 0.055, 2], strip * 0.1, 0.5);
    }
    for (let i = 0; i < treads; i++) {                               // moving stairs
      const t = (i + 0.5) / treads, p = at(t, 0, lo + 0.05), a = at(t - 0.5 / treads, 0, lo), b = at(t + 0.5 / treads, 0, lo), run = Math.hypot(b[0] - a[0], b[2] - a[2]);
      m.box("rock", p, [run * 0.47, R * 0.035, R * 0.40], [...deck.map(c => c * (i % 2 ? 1.5 : 1.1)), 2], turner(Math.atan2(a[2] - b[2], b[0] - a[0])), strip * 0.55, 0.3);
    }
    if (skirt) m.tube("rock", Array.from({ length: n + 1 }, (_, i) => at(i / n, 0, 0.965)), R * 0.030, 6, [...warm, 2], strip * 1.2);      // lamps along the crown
    for (let i = 0; i < people; i++) {
      const t = (i + 0.25 + 0.5 * hash(i * 4.3 + ribs)) / people, p = at(t, lerp(-0.26, 0.26, hash(i * 8.9)), lo + (treads ? 0.10 : 0.03));
      m.person("rock", p, R * lerp(0.62, 0.96, hash(i * 2.7 + 5)), [[0.050, 0.022, 0.016], [0.013, 0.021, 0.044], [0.056, 0.046, 0.034], [0.018, 0.014, 0.015]][i % 4], strip * 0.35, i * 2.9 + ribs);
    }
    if (cradle) for (let i = 1; i < cradle; i++) {
      const p = at(i / cradle, 0, lo - 0.26), y = g.T(p[0], p[2]) + 60;
      if (y - p[1] < 40) continue;
      m.box("rock", [p[0], (p[1] + y) / 2, p[2]], [R * 0.17, (y - p[1]) / 2, R * 0.36], [...steel.map(c => c * 0.7), 1.5], null, 0, 0.1);
      m.box("rock", [p[0], y - 66, p[2]], [R * 0.36, 26, R * 0.56], [...steel.map(c => c * 0.6), 1.4], null, 0, 0.1);
    }
  }

  // Reef builders of the coral worlds.
  const CORAL = [[0.40, 0.21, 0.13], [0.36, 0.28, 0.12], [0.31, 0.17, 0.22], [0.15, 0.24, 0.17], [0.44, 0.34, 0.22], [0.20, 0.19, 0.28], [0.34, 0.31, 0.19]];
  function coral(g, X, D, size, kind, seed, lift = 0) {
    const m = g.m, tint = CORAL[Math.floor(hash(seed * 3.3) * CORAL.length)], foot = [X, g.T(X, D) + 12 - lift, D];
    if (kind === "table") {
      const lean = turner(hash(seed) * TAU, 0.12 * (hash(seed * 2.1) - 0.5), 0.16 * (hash(seed * 1.3) - 0.5));
      m.lathe("rock", foot, v => [size * lerp(0.16, 0.10, v), v * size * 0.46], 8, 2, [...tint.map(c => c * 0.4), 0.8]);
      m.lathe("rock", add3(foot, [0, -size * 0.40, 0]), v => v < 0.5 ? [size * (v / 0.5), size * 0.24 * (v / 0.5) ** 2] : v < 0.6 ? [size, size * lerp(0.24, 0.32, (v - 0.5) / 0.1)] : [size * (1 - (v - 0.6) / 0.4), size * (0.32 - 0.10 * Math.sin((v - 0.6) / 0.4 * 1.57))],
        26, 8, (u, v) => { const k = v < 0.5 ? 0.35 : 0.8 + 0.5 * hash(Math.round(u * 26) + seed); return [tint[0] * k, tint[1] * k, tint[2] * k, 0.75]; },
        { turn: lean, shape: a => 1 + 0.16 * Math.sin(a * 3 + seed) + 0.09 * Math.sin(a * 7 + seed * 2) });
    } else if (kind === "brain") {
      m.ball("rock", add3(foot, [0, -size * 0.18, 0]), [size, size * 0.74, size * 0.94], 20, 12, (u, v, p) => {
        const k = 0.55 + 0.75 * fbm(p[0] * 0.03, p[1] * 0.03, p[2] * 0.03, 2); return [tint[0] * k, tint[1] * k, tint[2] * k, 0.8];
      }, { shape: d => 1 + 0.10 * Math.sin(d[0] * 9 + seed) * Math.sin(d[2] * 8) + 0.05 * Math.sin(d[1] * 17 + d[0] * 13) });
    } else {
      const arms = 9 + Math.floor(hash(seed * 7.9) * 6);
      for (let i = 0; i < arms; i++) {
        const a = i * 2.39996 + seed, r = 0.18 + 0.62 * Math.sqrt(i / arms), len = size * lerp(0.75, 1.25, hash(seed * 5 + i));
        const dir = [Math.cos(a) * r, -1, Math.sin(a) * r], bend = 0.22 * (hash(i + seed) - 0.5);
        const pts = [0, 0.35, 0.7, 1].map(t => [foot[0] + dir[0] * len * t * (1 + bend * t), foot[1] - len * t * (1 - 0.18 * r * t), foot[2] + dir[2] * len * t]);
        m.tube("rock", pts, v => size * lerp(0.095, 0.035, v), 6, (u, v) => { const k = 0.55 + 0.95 * v; return [tint[0] * k, tint[1] * k, tint[2] * k, 0.9]; });
      }
    }
  }
  function coralGarden(g, count, seed0, place) {
    for (let i = 0; i < count; i++) {
      const s = seed0 + i * 1.37, at = place(hash(s * 1.9), hash(s * 4.7), i);
      if (!at) continue;
      const pick = hash(s * 6.1), kind = pick < 0.34 ? "table" : pick < 0.62 ? "brain" : "branch";
      coral(g, at[0], at[1], lerp(46, 118, hash(s * 8.3)) * (at[2] || 1) * (kind === "table" ? 1.25 : kind === "brain" ? 0.8 : 1), kind, s, at[3] || 0);
    }
  }

  // ================================================================ v5: the worlds
  const lampRow = (n, f) => Array.from({ length: n }, (_, i) => f(i, n));
  const rgb = hex => [16, 8, 0].map(s => (((hex >> s) & 255) / 255) ** 2);     // same square law as lin() in the shaders
  const unit = v => norm3(v);
  const WHITE = [1, 1, 1], NO_COAT = [0, 0, 0, 0];

  // --- 黒潮沖磯: basalt organ pipes, a drop-off into the Kuroshio, and whitewater rolling off the stacks.
  function basalt(g, X, D, r, top, seed) {
    const foot = g.T(X, D) + 160, lean = 0.02 * (hash(seed) - 0.5), k = lerp(0.62, 1.12, hash(seed * 2.3));
    const c = [0.74 * k, 0.80 * k, 0.94 * k, 0], pt = (i, y) => {
      const a = (i + 0.5) / 6 * TAU;
      return [X + Math.cos(a) * r + (foot - y) * lean, y, D + Math.sin(a) * r];
    };
    const joints = Math.max(2, Math.round((foot - top) / 210));
    for (let i = 0; i < 6; i++) g.m.surf("rock", 1, joints, (u, v) => {
      const p = pt(i + u, lerp(top, foot, v)), q = 1 + 0.035 * (hash(Math.round(v * joints) * 3.1 + seed) - 0.5) * 2;
      return [X + (p[0] - X) * q, p[1], D + (p[2] - D) * q];
    }, (u, v) => { const e = lerp(1.06, 0.62, v); return [c[0] * e, c[1] * e, c[2] * e, 0]; }, 0, 0.22);
    const tilt = 0.16 * (hash(seed * 5.1) - 0.5);
    g.m.surf("rock", 6, 1, (u, v) => { const p = pt(u * 6, top); return [lerp(X + (foot - top) * lean, p[0], v), top + (lerp(X, p[0], v) - X) * tilt, lerp(D, p[2], v)]; }, [c[0] * 1.35, c[1] * 1.35, c[2] * 1.25, 0], 0, 0.2);
  }
  function basaltBank(g, { X, D, w, d, r, seed, height }) {
    const sx = r * 1.74, sz = r * 1.51;
    for (let j = 0; j * sz < d; j++) for (let i = 0; i * sx < w; i++) {
      const x = X - w / 2 + (i + (j % 2) * 0.5) * sx, z = D - d / 2 + j * sz, s = seed + j * 57.3 + i * 3.71;
      const h = height((x - X) / (w / 2), (z - D) / (d / 2), s);
      if (h > 40) basalt(g, x, z, r * 0.985, g.T(x, z) - h, s);
    }
  }

  // --- polar ice
  const floes = (() => {           // jagged plates: distance to the nearest lead, and which plate it is
    const cell = 980;
    return (X, D) => {
      const wx = X + (fbm(X * 0.0021, D * 0.0021, 3.3, 3) - 0.5) * 520, wz = D * 1.12 + (fbm(X * 0.0021, D * 0.0021, 9.1, 3) - 0.5) * 520;
      const i = Math.floor(wx / cell), j = Math.floor(wz / cell);
      let a = 1e9, b = 1e9, id = 0;
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) {
        const s = (i + p) * 12.9 + (j + q) * 78.2, cx = (i + p + 0.12 + 0.76 * hash(s)) * cell, cz = (j + q + 0.12 + 0.76 * hash(s + 4.4)) * cell;
        const d = Math.hypot(wx - cx, wz - cz);
        if (d < a) { b = a; a = d; id = s; } else if (d < b) b = d;
      }
      return [b - a, hash(id * 1.7)];
    };
  })();
  function icePack(g) {
    const under = (X, D) => {
      const [edge, id] = floes(X, D);
      if (id < 0.20) return -420;                               // open water
      const e = edge - 95;
      const rubble = ridged(X * 0.0042, D * 0.0042, 2.2, 4) ** 3 * 190 * Math.exp(-Math.max(0, e) / 170);
      return lerp(-420, -120 + id * 130 + fbm(X * 0.0030, D * 0.0030, 5.5, 4) * 120 + rubble, smoothstep(-26, 60, e));
    };
    g.m.surf("ice~", 220, 92, (u, v) => {
      const D = lerp(1180, 8300, v ** 1.8), X = X0 + (u - 0.5) * 2 * (2600 + D * 1.02);
      return [X, under(X, D), D];
    }, (u, v, p) => { const k = 0.72 + 0.5 * fbm(p[0] * 0.006, p[2] * 0.006, 1.7, 3); return [k, k, k, 0]; }, 0, 0.35);
  }
  function iceKeel(g, X, D, w, reach, yaw, seed) {
    const turn = turner(yaw), top = -260;
    g.m.surf("ice", 46, 26, (u, v) => {
      const a = u * TAU, slabs = 0.70 + 0.62 * ridged(Math.cos(a) * 1.7 + seed, v * 3.4, Math.sin(a) * 1.7, 3);
      const step = 1 - 0.13 * Math.floor(v * 7 + 0.9 * hash(Math.floor(u * 9) + seed));
      const r = w * Math.max(v > 0.99 ? 0.01 : 0.16, (1 - v) ** 0.70 * slabs * (0.55 + 0.45 * step));
      const p = turn([Math.cos(a) * r, 0, Math.sin(a) * r * 0.46]);
      return [X + p[0] + 60 * Math.sin(v * 3 + seed), top + v * reach * (0.86 + 0.28 * vnoise(Math.cos(a) * 2.2 + seed, Math.sin(a) * 2.2, 0.5)), D + p[2]];
    }, (u, v) => { const k = 0.78 + 0.35 * hash(Math.floor(u * 9) * 2.3 + Math.floor(v * 7)); return [k, k, k, 0]; }, 0, 0.6, true);
    for (let i = 0; i < 22; i++) {                               // blocks heaved up along the ridge
      const s = seed * 3.1 + i, v = hash(s) ** 1.2 * 0.93, r = w * (1 - v) ** 0.70 * 0.80, a = hash(s * 2.7) * TAU, p = turn([Math.cos(a) * r, 0, Math.sin(a) * r * 0.46]);
      const q = lerp(0.42, 1, hash(s * 7.7)) * w * 0.34 * (1 - 0.5 * v), k = lerp(0.80, 1.15, hash(s * 5.5));
      g.m.box("ice", [X + p[0], top + v * reach, D + p[2]], [q, q * 0.26, q * 0.68], [k, k, k, 0], turner(hash(s * 3.3) * TAU, (hash(s * 4.1) - 0.5) * 1.5, (hash(s * 6.3) - 0.5) * 1.5), 0, 0.7);
    }
  }
  const scallop = (x, y, z) => { const n = vnoise(x * 0.0052, y * 0.0052, z * 0.0052); return (n * n * 0.7 + 0.3 * fbm(x * 0.013, y * 0.013, z * 0.013, 2)); };
  function iceArch(g, { X, D, half, crown, r, seed, deep = 0.62 }) {
    const m = g.m, N = 84, pts = [], fl = x => g.T(clamp(x, X - half * 1.3, X + half * 1.3), D) + 190;
    for (let i = 0; i <= N; i++) {
      const t = i / N, a = Math.PI * t, x = X - Math.cos(a) * half * (1 + 0.05 * Math.sin(a * 3 + seed));
      const y0 = fl(x);
      pts.push([x, lerp(y0, crown, Math.sin(a) ** 0.62), D + 60 * Math.sin(a * 2 + seed)]);
    }
    m.surf("ice", 34, N, (u, v) => {
      const p = pts[Math.round(v * N)], a = pts[Math.max(0, Math.round(v * N) - 1)], b = pts[Math.min(N, Math.round(v * N) + 1)];
      const t = norm3([b[0] - a[0], b[1] - a[1], 0]), n = [t[1], -t[0], 0], q = u * TAU;
      const foot = 1 + 0.75 * Math.abs(v * 2 - 1) ** 3;
      const c = Math.cos(q), s = Math.sin(q), x = p[0] + n[0] * c * r, y = p[1] + n[1] * c * r, z = p[2] + s * r;
      const k = r * foot * (0.80 + 0.62 * fbm(x * 0.0031 + seed, y * 0.0031, z * 0.0031, 3) - 0.34 * scallop(x, y, z));
      return [p[0] + n[0] * c * k, p[1] + n[1] * c * k, p[2] + s * k * deep * 1.7];
    }, (u, v, p) => { const k = 0.70 + 0.55 * fbm(p[0] * 0.004, p[1] * 0.009, p[2] * 0.004, 3); return [k, k, k, 0]; }, 0, 0.75, true);
  }
  function icicles(g, n, seed, place) {
    for (let i = 0; i < n; i++) {
      const s = seed + i * 1.71, [x, y, d, len] = place(hash(s), hash(s * 3.1), hash(s * 5.7));
      g.m.lathe("ice", [x, y, d], v => [len * 0.13 * (1 - v) ** 0.8 + 1, -v * len], 7, 5, [1.05, 1.05, 1.05, 0], { gloss: 0.8, shape: (a, v) => 1 + 0.25 * Math.sin(a * 3 + v * 9 + s) });
    }
  }

  // --- アトランティス: masonry
  const STONE = [0.64, 0.595, 0.49];
  const stone = (seed, k = 1) => (u, v, p) => {
    const alga = smoothstep(0.52, 0.74, fbm(p[0] * 0.0052 + seed, p[1] * 0.0052, p[2] * 0.0052, 3)), e = k * lerp(0.84, 1.10, vnoise(p[0] * 0.012, p[1] * 0.012, p[2] * 0.012));
    return [lerp(STONE[0], 0.28, alga) * e, lerp(STONE[1], 0.40, alga) * e, lerp(STONE[2], 0.25, alga) * e, 0];
  };
  const flutes = (a, n = 18) => 1 - 0.105 * Math.abs(Math.sin(a * n / 2)) ** 0.8;
  function column(g, X, D, h, R, seed, { broken = 0, base = null } = {}) {
    const m = g.m, y = (base ?? g.T(X, D)) + (base === null ? 34 : 0), foot = [X, y, D], col = stone(seed), tall = broken ? h * broken : h;
    m.box("ruin", add3(foot, [0, -22, 0]), [R * 1.55, 26, R * 1.55], col, turner(0.05 * (hash(seed) - 0.5)));
    m.lathe("ruin", add3(foot, [0, -48, 0]), v => [R * (1.34 - 0.24 * v + 0.12 * Math.sin(v * Math.PI)), v * 46], 28, 5, col);
    m.lathe("ruin", add3(foot, [0, -92, 0]), (v, a) => {
      const q = Math.min(1, v * 14 / 13), r = R * (1.05 - 0.17 * q * tall / h + 0.03 * Math.sin(q * Math.PI));
      if (v > 13.5 / 14) return [broken ? 0 : r * 0.5, tall - 150 - (broken ? R * 0.5 : 0)];
      return [r, q * (tall - 150) - (broken && q > 0.92 ? R * 0.9 * vnoise(Math.cos(a) * 2 + seed, Math.sin(a) * 2, 1.5) : 0)];
    }, 90, 14, (u, v, p) => { const c = stone(seed)(u, v, p), e = 0.76 + 0.30 * smoothstep(0, 0.16, v); return [c[0] * e, c[1] * e, c[2] * e, 0]; }, { shape: a => flutes(a) });
    if (broken) return;
    const top = y - 92 - (tall - 150);
    m.lathe("ruin", [X, top, D], v => [R * (0.90 + 0.58 * Math.sin(v * 1.57)), v * 48], 30, 6, col);
    m.box("ruin", [X, top - 66, D], [R * 1.60, 20, R * 1.60], col);
  }
  function drum(g, X, D, len, R, yaw, seed, sink = 0.24) {        // a fallen length of column
    const roll = Math.PI / 2 + 0.05 * (hash(seed) - 0.5), turn = turner(yaw, 0, roll), y = g.T(X, D) - R * (1 - sink);
    g.m.lathe("ruin", [X, y, D], (v, a) => {
      const chip = R * 0.26 * vnoise(Math.cos(a) * 2.4 + seed, Math.sin(a) * 2.4, 7.7);
      return v < 0.09 ? [R * v / 0.09, chip] : v > 0.91 ? [R * (1 - v) / 0.09, len - chip] : [R, lerp(chip, len - chip, (v - 0.09) / 0.82)];
    }, 72, 12, stone(seed), { turn, shape: a => flutes(a, 18) });
  }
  function hewn(g, X, D, half, yaw, seed, sink = 0.3, tip = 0) {
    const warp = p => p.map((q, i) => q * (1 - 0.13 * hash(seed + i * 3 + (p[0] > 0 ? 1 : 0) + (p[1] > 0 ? 2 : 0) + (p[2] > 0 ? 4 : 0))));
    g.m.box("ruin", [X, g.T(X, D) - half[1] * (1 - 2 * sink), D], half, stone(seed), turner(yaw, tip, tip * 0.7), 0, 0, warp);
  }
  function stoneArch(g, { X, D, w, h, thick, depth, yaw = 0, seed = 1, base = null }) {
    const m = g.m, y = (base ?? g.T(X, D)) + 40, turn = turner(yaw), c = [X, y, D], col = stone(seed), R = w / 2, spring = h - R;
    const put = p => add3(c, turn(p));
    for (const s of [-1, 1]) {
      const q = put([s * (R + thick / 2), -spring / 2, 0]), b = put([s * (R + thick / 2), -spring, 0]), f = put([s * (R + thick / 2), -30, 0]);
      m.box("ruin", q, [thick / 2, spring / 2, depth], col, turn);
      m.box("ruin", b, [thick / 2 + 22, 20, depth + 22], col, turn);
      m.box("ruin", f, [thick / 2 + 34, 44, depth + 34], col, turn);
    }
    const stones = 15;
    for (let i = 0; i < stones; i++) {                              // voussoirs, each a little proud of the next
      const a0 = Math.PI * (i + 0.02) / stones, a1 = Math.PI * (i + 0.98) / stones, key = i === (stones - 1) / 2, o = key ? 46 : 14 * hash(i + seed), z = depth + (key ? 30 : 10 * hash(i * 2 + seed));
      const ring = (a, r, d) => put([-Math.cos(a) * r, -spring - Math.sin(a) * r, d]);
      const A = q => lerp(a0, a1, q);
      m.surf("ruin", 2, 1, (u, v) => ring(A(u), lerp(R, R + thick + o, v), -z), col);
      m.surf("ruin", 2, 1, (u, v) => ring(A(u), lerp(R, R + thick + o, v), z), col);
      m.surf("ruin", 2, 1, (u, v) => ring(A(u), R, lerp(-z, z, v)), stone(seed, 0.72));
      m.surf("ruin", 2, 1, (u, v) => ring(A(u), R + thick + o, lerp(-z, z, v)), col);
    }
  }
  function temple(g, X, D, W, H) {
    const m = g.m, n = 6, y0 = g.T(X, D) + 30, R = W / n * 0.215;
    for (let i = 0; i < 4; i++) m.box("ruin", [X, y0 - 24 - i * 52, D + 260], [W / 2 + 330 - i * 78, 28, 720 - i * 78], stone(3 + i));
    const deck = y0 - 208;
    for (let i = 0; i < n; i++) if (i !== 4) column(g, X + (i / (n - 1) - 0.5) * (W - 2 * R * 1.6), D - 90, H, R, 20 + i, { base: deck });
    column(g, X + (4 / (n - 1) - 0.5) * (W - 2 * R * 1.6), D - 90, H, R, 26, { base: deck, broken: 0.56 });
    const eave = deck - H - 30;
    for (const [a, b] of [[-0.5, 0.17], [0.245, 0.5]]) {            // the lintel has lost a length over the broken column
      m.box("ruin", [X + W * (a + b) / 2, eave - 50, D - 90], [W * (b - a) / 2 + (a < 0 ? 30 : 20), 54, R * 1.5], stone(31, 0.95));
      m.box("ruin", [X + W * (a + b) / 2, eave - 172, D - 84], [W * (b - a) / 2 + (a < 0 ? 26 : 18), 66, R * 1.4], stone(33, 0.88));
      for (let q = a + 0.012; q < b - 0.02; q += 0.05) for (const s of [-1, 0, 1]) m.box("ruin", [X + W * q + s * 17 + 20, eave - 172, D - 84 - R * 1.45], [6, 58, 9], stone(35, 1.05));
      m.box("ruin", [X + W * (a + b) / 2, eave - 252, D - 90], [W * (b - a) / 2 + (a < 0 ? 56 : 44), 16, R * 2.0], stone(37));
    }
    const pk = W * 0.155, ye = eave - 268, zf = D - 90 - R * 1.7;       // pediment, snapped off towards the right
    const roof = u => ye - pk * (1 - Math.abs(u * 2 - 1)) + (u > 0.70 ? 9000 * (u - 0.70) ** 2 * 0.12 : 0);
    const X_ = u => X + (u - 0.5) * (W + 90), cut = 0.80;
    m.surf("ruin", 26, 3, (u, v) => [X_(u * cut), lerp(roof(u * cut), ye, v), zf + 40], stone(41, 0.80));
    m.surf("ruin", 26, 1, (u, v) => [X_(u * cut), roof(u * cut) - 26, lerp(zf - 26, zf + 900, v)], stone(43));
    m.surf("ruin", 26, 1, (u, v) => [X_(u * cut), lerp(roof(u * cut) - 26, roof(u * cut) + 26, v), zf - 26], stone(45, 1.1));
    // cella: a dark room with something still shining in it
    m.box("ruin", [X - W * 0.29, deck - H / 2, D + 520], [W * 0.19, H / 2, 40], stone(47, 0.55));
    m.box("ruin", [X + W * 0.29, deck - H / 2, D + 520], [W * 0.19, H / 2, 40], stone(48, 0.55));
    m.box("ruin", [X, deck - H * 0.90, D + 520], [W * 0.12, H * 0.10, 40], stone(49, 0.55));
    m.surf("rock~", 8, 10, (u, v) => [X + (u - 0.5) * W * 0.22, deck - H * 0.82 * (1 - v), D + 640], [0.30, 0.74, 0.62, 2], (u, v) => 0.62 * Math.sin(u * Math.PI) ** 0.7 * (0.35 + 0.65 * v));
  }

  // --- boulder heaps built from the scanned rocks
  const heap = (list, tint) => list.map(([asset, wx, z, sx, sy, sz, yaw, sink]) => ({ asset, wx, z, sx, sy, sz, yaw, sink, tint }));
  const [BOULDER, ARCH, SPIRE] = ["kelp_boulder_a", "kelp_arch", "kelp_spire"];

  // Kaiyukan's column of rock: radius at height h (0 foot .. 1 surface) in direction a.
  const PINNACLE = { wx: 2400, D: 3450, r: 560 };
  function pinnacleRadius(a, h) {
    const c = Math.cos(a), s = Math.sin(a), y = h * 1900;
    const waist = 1.32 - 0.92 * h + 0.50 * h * h + 0.42 * Math.exp(-(((h - 0.60) / 0.085) ** 2)) * (0.6 + 0.4 * Math.sin(a * 2 + 1)) + 0.30 * Math.exp(-(((h - 0.33) / 0.06) ** 2)) * (0.6 + 0.4 * Math.sin(a * 3)) + 0.34 * smoothstep(0.84, 1, h);
    return PINNACLE.r * waist * (0.70 + 0.52 * ridged(c * 1.5 + 4, y * 0.0021, s * 1.5, 4)) + 36 * (fbm(c * 7, y * 0.014, s * 7, 2) - 0.5);
  }

  const KELP_TERRAIN = { rock: "rock", sand: "sand", rockTint: WHITE, sandTint: WHITE, twoScale: 1, rockScale: 1 };
  const SUN_DAY = SUN_DIR.map(v => Number(v.toFixed(4)));
  const OCEAN_SHAFTS = { dir: SUN_DAY.map(v => -v), cfg: [1, 0.65, 2150, 0], tint: [1.15, 1.25, 0.95], cone: 0 };
  const DOME = { deep: [0.28, 0.46, 0.54], mid: [0.95, 1.12, 1.05], zen: 1.85, halo: 1 };
  // Lamps of a tank: discs shining through the surface, and a cone of light under each.
  const tankLight = (lamps, width, tint, len = 2300, lean = 0, flare = 1.55) => ({
    lamps, shafts: { dir: unit([0.02, 1, 0.05]), cfg: [0.20, flare, len, lean], tint, cone: 1, list: lamps.map(([x, d, r]) => [x, d, width * (0.8 + r / 1600)]) },
  });

  const WORLDS = {
    kelp: {
      sun: SUN_DAY, dome: DOME, terrain: KELP_TERRAIN, wave: 1, canopy: 1, sky: 0, kelp: true, foamy: 0.55,
      shafts: OCEAN_SHAFTS, props: PROP_SPECS,
      height: terrainMetricY,
      rock: (X, Y, D) => clamp(smoothstep(0.05, 0.35, (1365.0 + 0.140 * (D - 1468.0) - Y) / 170.0) + 0.18 * Math.sin(X * 0.0021 + D * 0.0019), 0, 1),
    },

    okiai: {
      sun: SUN_DAY, dome: { deep: [0.10, 0.18, 0.32], mid: [0.62, 0.84, 1.05], zen: [1.7, 2.1, 2.0], halo: 1.25 }, wave: 1.7, canopy: 0, sky: 0.05, foamy: 1, foamFloor: 0.30,
      terrain: { ...KELP_TERRAIN, rockTint: [0.60, 0.66, 0.80], sandTint: [0.62, 0.70, 0.80] },
      shafts: { ...OCEAN_SHAFTS, tint: [0.95, 1.25, 1.35], cfg: [1.15, 0.8, 2300, 0] },
      // Reef flat at the lens, a wall climbing on the left, and beyond the lip nothing but the Kuroshio.
      height(X, D, c0, c1) {
        const px = seenX(X, D);
        let y = floorBase(X, D, c0, c1) - (swell(X, D) * 128 + chop(X, D) * 74 + grit(X, D) * 24) * (0.62 + 0.38 * smoothstep(2000, 4000, D));
        y -= smoothstep(1350, 100, px) * smoothstep(1900, 3600, D) * 760;
        y += smoothstep(2350, 3500, D + swell(X * 1.3, D * 0.6) * 300) * smoothstep(1300, 2100, px) * Math.max(0, 0.2 * D - 220);
        return Math.max(300, y);
      },
      rock: (X, Y, D) => clamp(0.34 + smoothstep(-0.42, 0.22, swell(X, D) * 0.8 + chop(X, D) * 0.5) * 0.8, 0, 1),
      props: heap([
        [ARCH, 2520, 0.47, 1640, 1240, 900, 0.10, 150], [ARCH, 3920, 0.52, 1180, 1050, 700, -0.22, 130],
        [SPIRE, 3010, 0.40, 1050, 2350, 880, 0.70, 240], [SPIRE, 1960, 0.32, 1350, 3000, 1050, 2.0, 300], [SPIRE, 3420, 0.28, 1500, 3600, 1150, 1.1, 320],
        [SPIRE, 4330, 0.38, 900, 2500, 800, 2.6, 240], [SPIRE, 2330, 0.22, 1200, 3300, 1000, -0.5, 300],
        [BOULDER, 420, 0.90, 520, 330, 470, 0.3, 92], [BOULDER, 1240, 0.86, 560, 420, 500, 1.9, 100], [BOULDER, 1780, 0.90, 480, 300, 430, -0.7, 88],
        [BOULDER, 2900, 0.88, 560, 340, 500, 2.3, 96], [BOULDER, 3500, 0.89, 520, 360, 470, 0.0, 110], [BOULDER, 4160, 0.84, 560, 480, 500, 2.1, 120],
        [BOULDER, 2160, 0.70, 520, 380, 470, 1.2, 90], [BOULDER, 3230, 0.66, 620, 470, 540, -1.0, 96],
      ], [0.60, 0.68, 0.86]),
      build(g) {
        const lobe = (x, z, s) => (1 - x * x * 0.8) * (0.55 + 0.45 * z);
        basaltBank(g, { X: atX(420, 3500), D: 3500, w: 2300, d: 900, r: 82, seed: 3, height: (x, z, s) => 1250 * lobe(x, z) * lerp(0.72, 1.15, vnoise(s * 0.21, 1, 2)) + 240 * (hash(s) - 0.4) });
        basaltBank(g, { X: atX(1120, 2850), D: 2850, w: 760, d: 420, r: 64, seed: 9, height: (x, z, s) => 620 * lobe(x, z) + 190 * (hash(s) - 0.4) });
        basaltBank(g, { X: atX(2960, 2550), D: 2550, w: 620, d: 420, r: 58, seed: 17, height: (x, z, s) => 430 * lobe(x, z) + 170 * (hash(s) - 0.4) });
        basaltBank(g, { X: atX(4280, 3300), D: 3300, w: 1000, d: 600, r: 78, seed: 23, height: (x, z, s) => 1180 * lobe(x, z) + 260 * (hash(s) - 0.4) });
      },
      foam: [[420, 3100, 11], [1150, 3300, 8], [1960, 3700, 10], [2560, 3000, 9], [3020, 3300, 10], [3600, 3600, 8], [4250, 3000, 8]],
    },

    arctic: {
      sun: unit([-0.52, -0.74, -0.42]), dome: { deep: [0.34, 0.50, 0.50], mid: [1.05, 1.22, 0.98], zen: [2.0, 2.3, 1.8], halo: 0.8 }, wave: 0.16, canopy: 0, sky: 0.62,
      terrain: { ...KELP_TERRAIN, rockTint: [0.72, 0.80, 0.90], sandTint: [0.72, 0.86, 1.06] },
      ice: { deep: rgb(0x0e86b4), glow: rgb(0xa8f0f6) },
      shafts: { dir: unit([0.60, 0.72, -0.30]), cfg: [0.8, 0.9, 2500, 0], tint: [1.15, 1.45, 1.45], cone: 0, list: lampRow(18, i => [lerp(-1900, 5200, (i + 0.5) / 18) + 240 * (hash(i * 3.3) - 0.5), lerp(1900, 4600, hash(i * 7.1)), lerp(150, 420, hash(i * 5.9))]) },
      height(X, D, c0, c1) {          // silt, combed by the keels of passing ice
        const s = Math.sin((X * 0.42 + D) * 0.0030 + 0.7 * Math.sin(X * 0.0009));
        return floorBase(X, D, c0, c1) - swell(X, D) * 46 - chop(X, D) * 20 + 66 * Math.max(0, s) ** 8 - 26 * Math.max(0, Math.sin((X * 0.42 + D) * 0.0030 + 0.7 * Math.sin(X * 0.0009) - 0.55)) ** 8;
      },
      rock: (X, Y, D) => 0.10 + 0.14 * smoothstep(0.2, 0.7, chop(X, D)),
      props: heap([
        [BOULDER, 560, 0.88, 300, 230, 280, 0.3, 60], [BOULDER, 1330, 0.80, 210, 170, 200, 1.7, 44], [BOULDER, 1500, 0.64, 420, 330, 380, 2.6, 80],
        [BOULDER, 2060, 0.90, 250, 180, 230, 0.8, 50], [BOULDER, 2960, 0.86, 340, 260, 310, 2.1, 66], [BOULDER, 2480, 0.52, 360, 300, 340, -0.6, 70],
        [BOULDER, 3500, 0.84, 330, 260, 300, 1.2, 66], [BOULDER, 4180, 0.74, 420, 340, 380, 0.2, 84], [BOULDER, 900, 0.42, 560, 400, 500, 1.1, 90], [BOULDER, 3380, 0.40, 520, 420, 480, -1.3, 90],
      ], [0.62, 0.68, 0.78]),
      build(g) {
        icePack(g);
        for (const [wx, D, w, reach, yaw, s] of [
          [240, 3300, 640, 1080, 0.2, 1.3], [1010, 4300, 820, 1160, -0.3, 2.9], [1640, 3000, 420, 760, 0.5, 4.1], [2230, 4700, 980, 1220, 0.1, 5.7],
          [2890, 3350, 620, 1030, -0.4, 7.3], [3480, 4400, 760, 1200, 0.3, 8.9], [4060, 2900, 560, 960, -0.2, 9.7], [4420, 4000, 720, 1250, 0.4, 11.9], [1960, 2300, 260, 470, 0.9, 13.3], [3300, 2350, 300, 560, 0.1, 15.1],
        ]) iceKeel(g, atX(wx, D), D, w, reach, yaw, s);
      },
    },

    antarctic: {
      sun: unit([-0.46, -0.78, -0.44]), dome: { deep: [0.30, 0.50, 0.58], mid: [1.10, 1.45, 1.25], zen: [2.0, 2.4, 2.1], halo: 1.1 }, wave: 0.7, canopy: 0, sky: 0.22,
      terrain: { ...KELP_TERRAIN, rockTint: [0.44, 0.48, 0.58], sandTint: [0.30, 0.34, 0.42] },
      ice: { deep: rgb(0x1768ac), glow: rgb(0x7ee8ff) },
      shafts: { dir: unit([0.52, 0.80, -0.26]), cfg: [0.5, 0.7, 2500, 0], tint: [1.0, 1.45, 1.75], cone: 0, list: lampRow(13, i => [lerp(-1500, 5000, (i + 0.5) / 13) + 200 * (hash(i * 4.7) - 0.5), lerp(1850, 3900, hash(i * 8.3)), lerp(130, 330, hash(i * 2.9))]) },
      height: (X, D, c0, c1) => floorBase(X, D, c0, c1) - swell(X, D) * 74 - chop(X, D) * 40 - grit(X, D) * 11 - smoothstep(3300, 5200, D) * 120,
      rock: (X, Y, D) => clamp(0.52 + 0.6 * swell(X, D) + 0.4 * chop(X, D), 0, 1),
      props: heap([
        [BOULDER, 330, 0.89, 420, 300, 380, 0.2, 80], [BOULDER, 1060, 0.86, 280, 220, 260, 1.4, 56], [BOULDER, 1420, 0.90, 200, 150, 190, 2.8, 40], [BOULDER, 1830, 0.88, 330, 240, 300, 0.9, 64],
        [BOULDER, 2660, 0.90, 260, 190, 240, 2.2, 50], [BOULDER, 3010, 0.80, 470, 360, 420, -0.5, 90], [BOULDER, 3540, 0.88, 380, 290, 340, 1.1, 84], [BOULDER, 4120, 0.82, 450, 380, 410, 2.7, 96],
        [BOULDER, 2240, 0.60, 300, 230, 280, 0.4, 56], [BOULDER, 780, 0.58, 480, 350, 430, 1.9, 84],
      ], [0.42, 0.46, 0.56]),
      build(g) {
        const m = g.m;
        // The berg: a cliff from the surface to the bottom, scooped by melt, holed by three caves, its corner facing picard.
        const caves = [[330, 960, 330, 360, 900], [1180, 1090, 230, 210, 620], [2760, 1000, 170, 250, 620]];
        m.surf("ice", 200, 78, (u, v) => {
          const front = Math.min(1, u / 0.84), back = clamp((u - 0.84) / 0.16, 0, 1), wx = lerp(-420, 3080, front);
          let D = 4250 + 260 * Math.sin(front * 5.1 + 0.6) - 380 * smoothstep(0.72, 0, front), X = atX(wx, D);
          const y = lerp(-520, g.T(X, D) + 140, v);
          const melt = 200 * Math.sin(clamp((y - 100) / 1500, 0, 1) * Math.PI) ** 2;                     // undercut at mid-height
          D += melt * 0.8 + 330 * (fbm(X * 0.0016, y * 0.0011, 3.1, 4) - 0.5) - 120 * scallop(X, y, 40) + 60 * ridged(X * 0.004, y * 0.0009, 8, 2);
          const sy = Y0 + (y - Y0) * FOCAL / 4250;
          for (const [cx, cy, rx, ry, deep] of caves) {
            const q = Math.hypot((wx - cx) / rx, (sy - cy) / ry) + 0.22 * (vnoise(wx * 0.013, sy * 0.013, cx) - 0.5);
            D += deep * (1 - smoothstep(0.62, 1.04, q));
          }
          X += back * 260 * (1 - v * 0.5) + 130 * back * (fbm(v * 6, back * 5, 2, 3) - 0.5);
          return [X, y, D + back * 3600];
        }, (u, v, p) => {
          const band = 0.86 + 0.20 * Math.sin(p[1] * 0.021 + 3 * fbm(p[0] * 0.001, p[1] * 0.002, 1, 2)) * fbm(p[0] * 0.002, p[1] * 0.02, 4, 2);
          const hole = 1 - 0.52 * smoothstep(4700, 5250, p[2]) * (u < 0.84 ? 1 : 0);
          return [band * hole * 0.94, band * hole, band * lerp(1, hole, 0.6), 0];
        }, 0, 0.55);
        // Cathedral nave
        iceArch(g, { X: atX(2330, 2750), D: 2750, half: 1010, crown: 520, r: 205, seed: 2.2 });
        iceArch(g, { X: atX(2400, 3420), D: 3420, half: 1000, crown: 440, r: 210, seed: 5.8 });
        iceArch(g, { X: atX(3860, 2900), D: 2900, half: 640, crown: 330, r: 215, seed: 8.6 });
        iceArch(g, { X: atX(720, 3050), D: 3050, half: 760, crown: 560, r: 185, seed: 12.4 });
        icicles(g, 34, 3, (a, b, c) => { const t = lerp(0.16, 0.84, a) * Math.PI, D = b < 0.5 ? 2750 : 3420; return [atX(b < 0.5 ? 2330 : 2400, D) - Math.cos(t) * 800, lerp(1700, b < 0.5 ? 690 : 610, Math.sin(t) ** 0.62) - 40, D + 90 * (c - 0.5), lerp(90, 330, c * c)]; });
        // Fallen growlers on the bottom
        for (const [wx, D, r, s] of [[1590, 2300, 190, 1], [3120, 2700, 240, 2], [210, 2500, 170, 3], [2050, 3700, 260, 4], [4330, 2350, 170, 5]]) {
          const X = atX(wx, D);
          m.ball("ice", [X, g.T(X, D) - r * 0.42, D], [r, r * 0.72, r * 0.86], 26, 16, [1, 1, 1, 0], { gloss: 0.8, shape: d => 0.72 + 0.56 * ridged(d[0] * 1.4 + s * 3, d[1] * 1.4, d[2] * 1.4, 3) });
        }
        // Distant tabular bergs keep picard's horizon alive.
        for (const [wx, D, w, d] of [[3560, 6200, 1500, 1050], [4520, 5600, 900, 1200]]) m.surf("ice~", 40, 18, (u, v) => {
          const a = Math.PI * (1 + u), k = 1 - 0.34 * v ** 2 + 0.16 * (fbm(u * 9 + wx, v * 5, 1, 3) - 0.5);
          return [atX(wx, D) + Math.cos(a) * w * k, lerp(-520, d, v), D + Math.sin(a) * 700 * k];
        }, [1, 1, 1, 0], 0, 0.4);
      },
    },

    churaumi: {
      sun: unit([-0.16, -0.95, -0.27]), dome: { deep: [0.30, 0.46, 0.60], mid: [0.90, 1.05, 1.10], zen: [2.1, 2.2, 2.0], halo: 1.2 }, wave: 0.55, canopy: 0, sky: 0.30,
      terrain: { ...KELP_TERRAIN, rockTint: [2.30, 2.05, 1.62], sandTint: [1.62, 1.78, 2.10] }, coat: [0.30, 0.275, 0.215, 0.78], net: 1.21,
      ...tankLight([[-900, 3000, 620], [600, 2500, 560], [1500, 3500, 700], [2350, 2700, 640], [3150, 3400, 720], [4000, 2700, 620], [4900, 3600, 700], [2500, 5600, 900], [600, 5400, 900], [4600, 5600, 900]].map(l => [...l, 0.9]), 620, [1.35, 1.55, 1.45], 2450, 0, 1.1),
      lampCol: [0.95, 1.0, 0.95],
      height(X, D, c0, c1) {
        const px = seenX(X, D);
        const rise = smoothstep(2150, 150, px + swell(X, D) * 210) * smoothstep(1500, 4000, D) * 1050 + smoothstep(3900, 4700, px) * smoothstep(2300, 4300, D) * 420;
        return floorBase(X, D, c0, c1) - ledges(rise, 175) - (chop(X, D) * 24 + grit(X, D) * 12) * smoothstep(20, 180, rise) - swell(X, D) * 20;
      },
      rock(X, Y, D) {
        const px = seenX(X, D), rise = smoothstep(2150, 150, px + swell(X, D) * 210) * smoothstep(1500, 4000, D) * 1050 + smoothstep(3900, 4700, px) * smoothstep(2300, 4300, D) * 420;
        return smoothstep(70, 165, rise);
      },
      props: heap([
        [BOULDER, 160, 0.86, 560, 440, 500, 0.4, 110], [BOULDER, 860, 0.84, 460, 330, 420, 1.8, 90], [BOULDER, 1420, 0.78, 420, 330, 380, 2.4, 80], [ARCH, 1130, 0.54, 900, 660, 560, 0.2, 110],
        [BOULDER, 1880, 0.66, 420, 300, 380, 0.9, 74], [BOULDER, 4240, 0.72, 520, 400, 460, 1.3, 96], [BOULDER, 3480, 0.90, 260, 170, 240, 0.2, 46], [SPIRE, 330, 0.44, 900, 980, 800, 1.6, 160],
      ], [2.60, 2.25, 1.75]),
      build(g) {
        gallery(g, { path: t => { const wx = lerp(-500, 4900, t), D = 5050 - 620 * Math.cos((t - 0.5) * Math.PI) + 520; return [atX(wx, D), D]; }, panes: 13, top: 60, bottom: 1330, floorAt: g.T,
          wall: [0.030, 0.105, 0.150], glow: [0.030, 0.190, 0.300], glowTop: [0.008, 0.045, 0.100], power: 1.9, mullion: 40, crowd: 58, height: 290, lip: [0.10, 0.22, 0.27] });
        coralGarden(g, 150, 40, (a, b) => { const D = lerp(1950, 3900, a), wx = lerp(-60, 1900, b ** 1.25), X = atX(wx, D); return WORLDS.churaumi.rock(X, 0, D) > 0.4 ? [X, D, 0.40 + D / 5200] : null; });
        coralGarden(g, 16, 160, (a, b) => { const D = lerp(2300, 3500, a), X = atX(lerp(3980, 4440, b), D); return WORLDS.churaumi.rock(X, 0, D) > 0.3 ? [X, D, 1.3] : null; });
      },
    },

    hakkeijima: {
      sun: unit([-0.10, -0.97, -0.22]), dome: { deep: [0.42, 0.62, 0.66], mid: [1.05, 1.15, 1.08], zen: [2.0, 2.1, 1.9], halo: 0.7 }, wave: 0.42, canopy: 0, sky: 0.30,
      terrain: { ...KELP_TERRAIN, rockTint: [0.90, 0.96, 0.96], sandTint: [1.25, 1.44, 1.58] }, coat: [0.150, 0.180, 0.175, 0.5], net: 0.88,
      ...tankLight(lampRow(16, (i, n) => { const a = i / n * TAU; return [2500 + Math.cos(a) * 1900, 3550 + Math.sin(a) * 1500, 300, 1.25]; }), 330, [1.35, 1.65, 1.50], 2350, 0.00006, 1.5),
      lampCol: [1.0, 1.0, 0.92],
      height: (X, D, c0, c1) => floorBase(X, D, c0, c1) - swell(X, D) * 34 - chop(X, D) * 17,
      rock: () => 0.02,
      props: heap([
        [BOULDER, 380, 0.88, 520, 360, 460, 0.5, 96], [BOULDER, 900, 0.80, 380, 300, 340, 2.0, 74], [BOULDER, 1500, 0.90, 300, 200, 280, 1.1, 54], [BOULDER, 2860, 0.89, 440, 300, 400, 2.5, 84], [BOULDER, 3080, 0.80, 330, 260, 300, 0.4, 64],
        [BOULDER, 3560, 0.88, 460, 330, 420, -0.3, 96], [BOULDER, 4210, 0.80, 480, 390, 430, 1.7, 100], [SPIRE, 170, 0.50, 700, 760, 620, 0.9, 130], [BOULDER, 2020, 0.34, 900, 520, 780, 1.4, 120],
      ], [0.86, 0.98, 1.02]),
      build(g) {
        gallery(g, { path: t => { const wx = lerp(-500, 4900, t), D = 5150 - 420 * (Math.abs(t - 0.5) * 2) ** 2.4; return [atX(wx, D), D]; }, panes: 9, top: 420, bottom: 1180, floorAt: g.T,
          wall: [0.055, 0.230, 0.270], glow: [0.050, 0.210, 0.260], glowTop: [0.020, 0.090, 0.130], power: 0.9, mullion: 70, crowd: 22, height: 270 });
        // アクアチューブ: the escalator climbs through the tank from spock's floor to picard's surface.
        tunnel(g, { path: t => { const wx = lerp(-330, 4760, t), D = 3350 - 760 * Math.sin(clamp(t * 1.06, 0, 1) * Math.PI) ** 1.2; return [atX(wx, D), lerp(1330, -40, smoothstep(0.02, 1.10, t) * 0.55 + t * 0.45), D]; },
          n: 90, R: 300, ribs: 27, steel: [0.36, 0.42, 0.45], deck: [0.20, 0.125, 0.060], warm: [1.0, 0.66, 0.30], strip: 0.95, treads: 130, people: 22, cradle: 11, ribSize: 17 });
      },
    },

    kasai: {
      sun: unit([-0.08, -0.98, -0.18]), dome: { deep: [0.20, 0.32, 0.50], mid: [0.66, 0.82, 1.05], zen: [1.8, 2.0, 2.1], halo: 0.8 }, wave: 0.40, canopy: 0, sky: 0.10,
      terrain: { ...KELP_TERRAIN, rockTint: [0.66, 0.74, 0.88], sandTint: [0.52, 0.66, 0.90] }, net: 0.83,
      ...tankLight(lampRow(18, (i, n) => { const a = (i + 0.5) / n * TAU; return [2300 + Math.sin(a) * 3000, 5000 - Math.cos(a) * 2850, 330, 1.35]; }), 430, [1.15, 1.55, 1.85], 2500, 0.00012, 1.6),
      lampCol: [0.85, 1.0, 1.15],
      height: (X, D, c0, c1) => floorBase(X, D, c0, c1) - swell(X, D) * 15,
      rock: () => 0.0,
      props: [],
      build(g) {
        const m = g.m, cx = 2300, cz = 5000;
        // Inner drum: the audience sits inside the ring and looks out at the tuna.
        const arc = (R, a0, a1) => t => { const a = lerp(a0, a1, t); return [cx + Math.sin(a) * R, cz - Math.cos(a) * R]; };
        gallery(g, { path: arc(2050, -1.75, 1.75), panes: 17, top: 380, bottom: 1130, floorAt: g.T, wall: [0.022, 0.060, 0.125], glow: [0.150, 0.360, 0.560], glowTop: [0.020, 0.070, 0.170], power: 0.95, mullion: 26, crowd: 46, height: 300, lip: [0.09, 0.17, 0.26] });
        // Outer ring wall curving away on both flanks, ribbed like a stadium.
        for (const s of [-1, 1]) {
          const path = arc(4500, s * 0.74, s * 2.45), N = 30;
          m.surf("rock~", 130, 10, (u, v) => { const p = path(u); return [p[0], lerp(-520, g.T(p[0], p[1]) + 150, v), p[1]]; }, (u, v) => { const k = 0.80 + 0.32 * Math.abs(Math.sin(u * N * Math.PI)) ** 6; return [0.018 * k, 0.062 * k, 0.150 * k, 1.7]; }, 0, 0.3);
          for (let i = 0; i <= N; i++) {
            const p = path(i / N), a = lerp(s * 0.74, s * 2.45, i / N), y1 = g.T(p[0], p[1]) + 130;
            const q = [p[0] - Math.sin(a) * 70, p[1] + Math.cos(a) * 70];
            m.box("rock~", [q[0], (y1 - 520) / 2, q[1]], [52, (y1 + 520) / 2, 88], [0.034, 0.098, 0.205, 1.8], turner(-a), 0, 0.3);
          }
          for (const y of [330, 1200]) m.tube("rock~", Array.from({ length: 100 }, (_, i) => { const p = path(i / 99), a = lerp(s * 0.74, s * 2.45, i / 99); return [p[0] - Math.sin(a) * 176, y, p[1] + Math.cos(a) * 176]; }), 26, 6, [0.12, 0.30, 0.46, 2], 0.30, 0.5);
        }
        // Kerbs that carry the eye round the raceway
        for (const [R, k] of [[2190, 0.55], [4300, 0.45]]) m.tube("rock", Array.from({ length: 160 }, (_, i) => { const p = arc(R, -2.3, 2.3)(i / 159); return [p[0], g.T(p[0], p[1]) - 2, p[1]]; }), 24, 7, [0.13 * k, 0.22 * k, 0.31 * k, 1.6], 0, 0.3);
      },
    },

    kaiyukan: {
      sun: unit([-0.12, -0.96, -0.25]), dome: { deep: [0.26, 0.44, 0.50], mid: [0.82, 1.05, 1.02], zen: [1.9, 2.2, 2.0], halo: 0.8 }, wave: 0.45, canopy: 0, sky: 0.12,
      terrain: { ...KELP_TERRAIN, rockTint: [0.92, 0.88, 0.86], sandTint: [1.05, 1.20, 1.26] }, net: 0.94,
      ...tankLight([[-1100, 3300], [250, 2600], [1250, 3600], [2050, 2700], [2980, 2750], [3700, 3500], [4550, 2700], [5700, 3400], [2600, 4900], [900, 5300], [4600, 5400]].map(l => [...l, 330, 1.7]), 470, [1.35, 1.70, 1.45], 2450, 0, 1.25),
      lampCol: [1.0, 1.05, 0.92],
      height(X, D, c0, c1) {
        const px = atX(PINNACLE.wx, PINNACLE.D), hill = Math.exp(-(((X - px) / 980) ** 2) - ((D - PINNACLE.D) / 820) ** 2);
        const seen = seenX(X, D), flank = (smoothstep(700, 0, seen) + smoothstep(3850, 4500, seen)) * smoothstep(1900, 3600, D);
        return floorBase(X, D, c0, c1) - swell(X, D) * 46 - chop(X, D) * 26 - hill * 300 - ledges(flank * 520, 170) - grit(X, D) * 13 * clamp(hill * 2 + flank, 0, 1);
      },
      rock(X, Y, D) {
        const px = atX(PINNACLE.wx, PINNACLE.D), hill = Math.exp(-(((X - px) / 980) ** 2) - ((D - PINNACLE.D) / 820) ** 2), seen = seenX(X, D);
        return clamp(smoothstep(0.16, 0.44, hill + 0.10 * chop(X, D)) + smoothstep(0.12, 0.40, (smoothstep(700, 0, seen) + smoothstep(3850, 4500, seen)) * smoothstep(1900, 3600, D)), 0, 1);
      },
      props: heap([
        [SPIRE, 330, 0.50, 1050, 1320, 860, 0.6, 180], [BOULDER, 760, 0.62, 720, 560, 620, 1.7, 120], [SPIRE, 60, 0.38, 1200, 2050, 1000, 2.4, 220], [BOULDER, 1180, 0.86, 420, 290, 380, 0.4, 80],
        [ARCH, 3790, 0.56, 980, 860, 640, 0.3, 120], [SPIRE, 4280, 0.46, 1050, 1750, 880, 1.9, 200], [BOULDER, 3440, 0.88, 460, 330, 410, 1.2, 96], [BOULDER, 4180, 0.84, 480, 420, 430, 2.6, 110],
        [BOULDER, 1930, 0.68, 560, 380, 480, 2.2, 90], [BOULDER, 2860, 0.70, 620, 430, 520, -0.6, 96], [BOULDER, 2330, 0.76, 420, 270, 380, 1.0, 70], [BOULDER, 1640, 0.90, 320, 210, 300, 2.9, 56], [BOULDER, 3060, 0.90, 340, 220, 310, 0.7, 60],
      ], [0.96, 0.90, 0.88]),
      build(g) {
        const m = g.m, D0 = PINNACLE.D, xc = atX(PINNACLE.wx, D0), y0 = g.T(xc, D0) + 260, H = y0 + 430;
        m.surf("rock", 120, 84, (u, v) => { const a = u * TAU, r = pinnacleRadius(a, 1 - v); return [xc + Math.cos(a) * r, y0 - (1 - v) * H, D0 + Math.sin(a) * r * 0.86]; }, (u, v, p, n) => {
          const life = smoothstep(0.46, 0.66, fbm(p[0] * 0.0042, p[1] * 0.0060, p[2] * 0.0042, 3)), top = smoothstep(0.10, 0.6, Math.abs(n[1])), k = 0.80 + 0.42 * fbm(p[0] * 0.012, p[1] * 0.012, p[2] * 0.012, 2);
          return [lerp(0.86, 1.60, life * 0.8) * k * (1 + 0.3 * top), lerp(0.86, 0.72, life) * k * (1 + 0.45 * top), lerp(0.90, 0.88, life) * k, 0];
        }, 0, 0.1, true);
        // Coral crowding its ledges
        for (let i = 0; i < 110; i++) {
          const s = 300 + i * 1.91, a = lerp(Math.PI * 0.98, Math.PI * 2.02, hash(s)), h = [0.60, 0.33, 0.62, 0.30, lerp(0.12, 0.9, hash(s * 2.2))][i % 5] + 0.045 * (hash(s * 3.9) - 0.3), r = pinnacleRadius(a, h) * 0.95;
          const X = xc + Math.cos(a) * r, D = D0 + Math.sin(a) * r * 0.86, y = y0 - h * H;
          coral(g, X, D, lerp(44, 96, hash(s * 7.3)), ["table", "branch", "branch", "table", "brain", "branch", "table"][i % 7], s, g.T(X, D) + 12 - y);
        }
        coralGarden(g, 26, 420, (a, b, i) => { const D = lerp(2250, 3500, a), X = atX(i % 2 ? lerp(3560, 4420, b) : lerp(-40, 900, b), D); return WORLDS.kaiyukan.rock(X, 0, D) > 0.4 ? [X, D, 1.15] : null; });
        // Eight-cornered gallery: tall panes between piers
        const corners = [[-700, 4300], [520, 5250], [1700, 5650], [3100, 5650], [4050, 5250], [5000, 4400]];
        gallery(g, { path: t => { const q = t * (corners.length - 1), i = Math.min(corners.length - 2, Math.floor(q)), k = q - i, D = lerp(corners[i][1], corners[i + 1][1], k); return [lerp(atX(...corners[i]), atX(...corners[i + 1]), k), D]; },
          panes: 15, top: -60, bottom: 1360, floorAt: g.T, wall: [0.050, 0.150, 0.165], glow: [0.055, 0.240, 0.250], glowTop: [0.015, 0.075, 0.110], power: 1.0, mullion: 92, crowd: 34, height: 280, lip: [0.12, 0.25, 0.26] });
      },
    },

    georgia: {
      sun: unit([-0.14, -0.95, -0.27]), dome: { deep: [0.22, 0.36, 0.52], mid: [0.76, 0.92, 1.05], zen: [2.0, 2.1, 2.1], halo: 1.1 }, wave: 0.55, canopy: 0, sky: 0.18,
      terrain: { ...KELP_TERRAIN, rockTint: [0.86, 0.88, 0.94], sandTint: [1.15, 1.32, 1.52] }, net: 0.88,
      ...tankLight([[-1500, 3700], [100, 2900], [1300, 4000], [2300, 2650], [3300, 3800], [4300, 2800], [5700, 3900], [2300, 5600], [300, 5700], [4500, 5700]].map(l => [...l, 620, 1.1]), 640, [1.10, 1.45, 1.70], 2550, 0, 1.2),
      lampCol: [0.88, 1.0, 1.12],
      height(X, D, c0, c1) {
        const seen = seenX(X, D), f = (smoothstep(900, 40, seen + swell(X, D) * 120) + smoothstep(3650, 4500, seen + swell(X, D) * 120)) * smoothstep(3000, 4700, D);
        return floorBase(X, D, c0, c1) - swell(X, D) * 40 - chop(X, D) * 18 - ledges(f * 1150, 230) - grit(X, D) * 16 * clamp(f * 2, 0, 1);
      },
      rock(X, Y, D) {
        const seen = seenX(X, D), f = (smoothstep(900, 40, seen + swell(X, D) * 120) + smoothstep(3650, 4500, seen + swell(X, D) * 120)) * smoothstep(3000, 4700, D);
        return smoothstep(0.05, 0.16, f);
      },
      props: heap([
        [BOULDER, 330, 0.89, 480, 320, 430, 0.8, 88], [BOULDER, 1380, 0.90, 340, 220, 310, 2.1, 60], [BOULDER, 2980, 0.90, 400, 260, 360, 0.3, 72], [BOULDER, 3520, 0.88, 440, 310, 400, 1.5, 92], [BOULDER, 4210, 0.86, 480, 400, 430, 2.8, 104],
        [SPIRE, 180, 0.30, 1500, 2050, 1200, 0.7, 260], [BOULDER, 760, 0.27, 1500, 1000, 1150, 1.9, 190], [SPIRE, 4380, 0.32, 1500, 2300, 1200, 2.2, 260], [BOULDER, 3700, 0.33, 1200, 900, 1050, 0.6, 190], [ARCH, 1290, 0.27, 1700, 1050, 1000, 0.15, 160],
      ], [0.88, 0.92, 1.00]),
      build(g) {
        // Theatre window: the largest single light in the hall.
        gallery(g, { path: t => { const wx = lerp(1240, 3420, t), D = 5350 - 260 * Math.cos((t - 0.5) * Math.PI); return [atX(wx, D), D]; }, panes: 5, top: 130, bottom: 1500, floorAt: g.T,
          wall: [0.020, 0.055, 0.110], glow: [0.210, 0.440, 0.620], glowTop: [0.045, 0.130, 0.270], power: 1.05, mullion: 22, crowd: 44, height: 300, lip: [0.08, 0.16, 0.24] });
        for (const s of [-1, 1]) g.m.surf("rock~", 40, 6, (u, v) => { const wx = s < 0 ? lerp(-700, 1240, u) : lerp(3420, 5100, u), D = 5350 - (s < 0 ? 1 - u : u) * 500; const X = atX(wx, D); return [X, lerp(-520, g.T(X, D) + 140, v), D]; }, [0.020, 0.062, 0.125, 1.5], 0, 0.2);
        // S-curved tunnel laid on the bottom, from spock's near corner round to picard's.
        tunnel(g, { path: t => { const D = 2960 + 640 * Math.sin(t * TAU * 1.04 + 0.35), wx = lerp(-260, 4700, t), X = atX(wx, D); return [X, floorBase(X, D, g.c0, g.c1) - 160, D]; },
          n: 110, R: 325, ribs: 13, steel: [0.24, 0.30, 0.38], deck: [0.050, 0.080, 0.135], warm: [0.55, 0.80, 1.0], strip: 0.60, people: 30, skirt: false, ribSize: 22, flat: 0.95 });
      },
    },

    atlantis: {
      sun: unit([-0.34, -0.84, -0.42]), dome: { deep: [0.42, 0.60, 0.62], mid: [1.05, 1.15, 1.02], zen: [2.2, 2.1, 1.7], halo: 1.5 }, wave: 0.9, canopy: 0, sky: 0.26,
      terrain: { rock: "ruinAlb", rockN: "ruinNR", sand: "sand", rockTint: [1.05, 0.98, 0.84], sandTint: [1.55, 1.42, 1.16], twoScale: 0, rockScale: 1.25 }, coat: [0.20, 0.185, 0.140, 0.6], net: 1.10,
      shafts: { dir: unit([0.34, 0.84, 0.42]), cfg: [0.9, 0.8, 2350, 0], tint: [1.55, 1.45, 0.95], cone: 0 },
      plaza(X, D) {
        const xc = atX(2420, 3300), e = 170 * (fbm(X * 0.0034, D * 0.0034, 4.4, 3) - 0.5) * 2;
        const main = inside(X + e, xc - 1130, xc + 1130, 60) * inside(D + e, 1560, 6400, 80);
        const gx = atX(3830, 2900), gate = inside(X - e, gx - 620, gx + 620, 60) * inside(D - e, 2200, 3700, 70);
        return clamp(main + gate, 0, 1);
      },
      height(X, D, c0, c1) {        // dunes drifting over the paving
        const p = this.plaza(X, D), drift = smoothstep(0.22, 0.60, chop(X * 0.9, D * 0.8 + 300));
        return floorBase(X, D, c0, c1) - (swell(X, D) * 62 + chop(X, D) * 30 + grit(X, D) * 6) * (1 - 0.86 * p) - 26 * p - 30 * drift * p;
      },
      rock(X, Y, D) { return this.plaza(X, D) * (1 - 0.92 * smoothstep(0.26, 0.52, chop(X * 0.9, D * 0.8 + 300) + 0.12 * grit(X * 2, D * 2))); },
      props: heap([[BOULDER, 90, 0.86, 460, 330, 420, 0.4, 90], [BOULDER, 1560, 0.74, 340, 240, 310, 1.8, 60], [BOULDER, 4330, 0.88, 420, 330, 380, 2.4, 96], [BOULDER, 3060, 0.60, 420, 300, 380, 0.7, 70]], [1.25, 1.20, 1.02]),
      build(g) {
        const m = g.m, xc = atX(2420, 3300);
        // Processional colonnade leading to the temple; some of it down.
        const rows = [[2350, 1, 1], [2820, 1, 0.42], [3290, 0.60, 1], [3760, 1, 1]];
        rows.forEach(([D, l, r], i) => { for (const [s, k] of [[-1, l], [1, r]]) column(g, xc + s * 960, D, 1330, 104, 60 + i * 2 + s, { broken: k < 1 ? k : 0 }); });
        const lintel = (X, D0, D1, drop = 0) => { const y = (g.T(X, D0) + g.T(X, D1)) / 2 + 34 - 1330 - 72; m.box("ruin", [X, y + drop, (D0 + D1) / 2], [112, 62, (D1 - D0) / 2 + 110], stone(71), turner(0, Math.atan2(g.T(X, D0) - g.T(X, D1), D1 - D0))); };
        lintel(xc - 960, 2350, 2820); lintel(xc + 960, 3290, 3760);
        temple(g, xc, 4750, 2150, 900);
        // Fallen drums and blocks
        for (const [wx, D, len, R, yaw, s] of [[2130, 1960, 400, 96, 0.5, 1], [2720, 2150, 300, 100, -0.9, 2], [1520, 2350, 560, 104, 0.15, 3], [3010, 2700, 520, 100, 2.4, 4], [2350, 3100, 340, 98, 1.2, 5], [880, 2000, 420, 104, -0.35, 6], [3560, 2050, 380, 100, 0.7, 7], [4150, 2500, 470, 104, 2.0, 8]]) drum(g, atX(wx, D), D, len, R, yaw, s);
        for (const [wx, D, a, b, c, yaw, s, tip] of [[1810, 1760, 120, 62, 90, 0.4, 11, 0.12], [2560, 1840, 90, 56, 84, 1.2, 12, 0.3], [2930, 1720, 130, 70, 100, 2.2, 13, -0.14], [560, 1760, 130, 72, 104, 0.9, 14, 0.2], [1250, 1840, 90, 60, 80, 1.9, 15, -0.3], [3420, 1700, 120, 66, 92, 0.2, 16, 0.16], [3980, 1850, 100, 70, 90, 1.4, 17, 0.35], [2240, 2520, 110, 60, 80, 0.7, 18, 0.2]]) hewn(g, atX(wx, D), D, [a, b, c], yaw, s, 0.3, tip);
        // Gate on picard, standing in line with the paving
        stoneArch(g, { X: atX(3830, 2900), D: 2900, w: 760, h: 1240, thick: 220, depth: 150, yaw: -0.10, seed: 81 });
        column(g, atX(3420, 3300), 3300, 1500, 110, 83); column(g, atX(4330, 3400), 3400, 1500, 110, 84, { broken: 0.7 });
        // Sunken amphitheatre on spock
        const ax = atX(610, 3650), ad = 3300, ay = g.T(ax, ad) + 30;
        for (let i = 0; i < 9; i++) {
          const r = 430 + i * 122, y = ay - i * 74, P = (q, rad, yy) => [ax + Math.cos(q) * rad, yy, ad + Math.sin(q) * rad * 0.92], A = u => lerp(-0.10, Math.PI + 0.10, u);
          m.surf("ruin", 56, 1, (u, v) => P(A(u), r, lerp(y - 74, y + 6, v)), stone(90 + i, 0.92));
          m.surf("ruin", 56, 1, (u, v) => P(A(u), lerp(r, r + 124, v), y - 74), stone(90 + i, 1.1));
        }
        for (const q of [0.55, 1.57, 2.6]) for (let i = 0; i < 9; i++) for (const k of [0, 1]) {      // stairways between the seats
          const r = 440 + i * 122 + k * 61, y = ay - i * 74 - 37 - k * 37;
          m.box("ruin", [ax + Math.cos(q) * r, y + 14, ad + Math.sin(q) * r * 0.92], [34, 32, 70], stone(110 + i), turner(-q + Math.PI));
        }
        for (let i = 0; i < 9; i++) { const q = 0.10 + i * 0.367; if (i === 3 || i === 6) continue; const R = 1660, X = ax + Math.cos(q) * R, D = ad + Math.sin(q) * R * 0.92; column(g, X, D, i === 1 ? 640 : 760, 74, 130 + i, { base: ay - 8 * 74 - 60, broken: i === 1 ? 0.5 : 0 }); }
        stoneArch(g, { X: atX(1330, 3050), D: 3050, w: 420, h: 840, thick: 140, depth: 110, yaw: 0.45, seed: 140 });
      },
    },
  };
  const THEME_KEYS = Object.keys(WORLDS);

  function groundAt(wx, z, theme = "kelp", canyonX0 = 3200, canyonX1 = 4400) {
    const w = WORLDS[theme] || WORLDS.kelp, D = metricD(z), X = atX(wx, D), eps = 36;
    const h = (x, d) => w.height(x, d, canyonX0, canyonX1), metricY = h(X, D);
    const dx = (h(X + eps, D) - h(X - eps, D)) / (2 * eps), dz = (h(X, D + eps) - h(X, D - eps)) / (2 * eps);
    const up = 1 / Math.hypot(dx, 1, dz);
    return {
      metricY, simY: metricToSimY(metricY, D), slopePitch: Math.atan(-dx), slopeRoll: Math.atan(-dz),
      rockMix: clamp(w.rock(X, metricY, D) + smoothstep(0.92, 0.68, up) * 0.90, 0, 1),        // as TERRAIN_FS blends it
    };
  }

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
      this.canyon = [3200, 4400];
      this.sarashi = 0;              // wanted wash of whitewater, 0 .. 1
      this.wash = 0;                 // drawn, follows it
      this.assets = null;
      this.theme = WORLDS[renderer.habitat] ? renderer.habitat : "kelp";
      this.world = WORLDS[this.theme];
      this.meshes = [];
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
        mesh: this._prog(MESH_VS, MESH_FS),
        meshShadow: this._prog(MESH_SHADOW_VS, MESH_SHADOW_FS),
        glass: this._prog(MESH_VS, GLASS_FS),
        foam: this._prog(FOAM_VS, FOAM_FS),
      };
      this._buildShadowFBO();
      this.dummyShadowTex = this._blankTex([255, 255, 255, 255]);
      this.noiseTex = this._noiseTexture();
      // Plain stand-ins of the right colour, so a world opened before its pictures arrive is never black.
      const flat = [128, 128, 255, 190];
      this.textures = {
        rockAlb: this._blankTex([104, 104, 98, 255]), rockNR: this._blankTex(flat), sandAlb: this._blankTex([176, 166, 142, 255]), sandNR: this._blankTex(flat),
        iceAlb: this._blankTex([170, 214, 238, 255]), iceNR: this._blankTex([128, 128, 255, 90]), ruinAlb: this._blankTex([150, 144, 126, 255]), ruinNR: this._blankTex(flat),
        frond: this._blankTex([0, 0, 0, 0]),
      };
      this._buildFoamMesh();
      this._buildSurfaceMesh();
      this._buildShaftMesh();
      this._buildStipeGeometry();
      this._buildBladeGeometry();
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this._buildWorldGeometry(...this.canyon);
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
      this.canyon = [canyonX0, canyonX1];
      this._buildTerrainMesh(canyonX0, canyonX1);
      this._buildPropsPlacement(canyonX0, canyonX1);
      this._placeShafts();
      this._placeFoam();
      if (this.world.kelp) this._buildKelpInstances(canyonX0, canyonX1);
      else this.stipeCount = this.bladeCount = 0;
      this._buildMeshes(canyonX0, canyonX1);
    }

    // ---------------------------------------------------------------- worlds
    // Opens another of the ten worlds. Unknown names are refused, the current one costs nothing.
    setTheme(habitatKey) {
      if (!Object.hasOwn(WORLDS, habitatKey)) return false;
      if (habitatKey === this.theme) return true;
      this.theme = habitatKey;
      this.world = WORLDS[habitatKey];
      this.wash = 0;
      if (this.programs.mesh) this._buildWorldGeometry(...this.canyon);
      return true;
    }

    // Whitewater from the swell breaking on the rocks: 0 calm .. 1 full wash. Only okiai and kelp have a coast.
    setSarashi(level) { this.sarashi = Number.isFinite(level) ? clamp(level, 0, 1) : 0; }

    // The seabed under world position wx at depth z, exactly as the terrain mesh is built.
    // metricY: height in metric space (down is positive); simY: the same point in simulation coordinates;
    // slopePitch > 0: ground climbs towards +X; slopeRoll > 0: ground climbs away from the lens (radians); rockMix: 0 sand .. 1 rock.
    groundContactAt(wx, z) { return groundAt(wx, z, this.theme, this.canyon[0], this.canyon[1]); }

    _buildMeshes(canyonX0, canyonX1) {
      const gl = this.gl;
      for (const m of this.meshes) { gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ebo); }
      this.meshes = [];
      if (!this.world.build) return;
      const m = new MeshBuilder();
      this.world.build({ m, c0: canyonX0, c1: canyonX1, T: (X, D) => this.world.height(X, D, canyonX0, canyonX1) });
      for (const [name, b] of m.batches) {
        const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ebo = gl.createBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.v), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(b.i), gl.STATIC_DRAW);
        [[0, 3, 0], [1, 3, 12], [2, 4, 24], [3, 2, 40]].forEach(([at, n, off]) => {      // locations fixed in MESH_VS
          gl.enableVertexAttribArray(at);
          gl.vertexAttribPointer(at, n, gl.FLOAT, false, MESH_FLOATS * 4, off);
        });
        gl.bindVertexArray(null);
        this.meshes.push({ kind: name.replace("~", ""), casts: !name.endsWith("~") && name !== "glass", vao, vbo, ebo, count: b.i.length });
      }
    }

    _placeShafts() {
      const gl = this.gl, list = this.world.shafts.list || this.oceanShafts;
      const inst = new Float32Array(list.length * 4);
      list.forEach((s, i) => inst.set([s[0], s[1], s[2], s[3] ?? hash(i * 11.9) * TAU], i * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shaftInstBuf);
      gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
      this.shaftCount = list.length;
      const lamps = this.world.lamps || [];
      this.lampData = new Float32Array(MAX_LAMPS * 4);
      this.lampCount = Math.min(MAX_LAMPS, lamps.length);
      lamps.slice(0, MAX_LAMPS).forEach((l, i) => this.lampData.set(l, i * 4));
    }

    _buildFoamMesh() {
      const gl = this.gl;
      this.foamVAO = gl.createVertexArray();
      this.foamBuf = gl.createBuffer();
      gl.bindVertexArray(this.foamVAO);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.foamBuf);
      for (const at of [1, 2]) {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 32, (at - 1) * 16);
        gl.vertexAttribDivisor(at, 1);
      }
      gl.bindVertexArray(null);
    }
    _placeFoam() {
      const gl = this.gl, puffs = [];
      for (const [wx, D, n] of this.world.foam || []) for (let i = 0; i < n; i++) {
        const s = wx * 0.37 + i * 2.17, d = D + 520 * (hash(s) - 0.5), X = atX(wx, D) + 760 * (hash(s * 2.3) - 0.5);
        puffs.push([X, lerp(-250, 40, hash(s * 3.9) ** 1.6), d, lerp(230, 470, hash(s * 5.1)), hash(s * 7.7) * TAU, lerp(0.10, 0.34, hash(s * 9.3)) * (i % 2 ? 1 : -1), lerp(70, 230, hash(s * 4.7)), lerp(120, 470, hash(s * 6.1))]);
      }
      puffs.sort((a, b) => b[2] - a[2]);
      this.foamCount = puffs.length;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.foamBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(puffs.flat()), gl.STATIC_DRAW);
    }

    // Four independent tileable cloud fields.
    _noiseTexture() {
      const gl = this.gl, N = 128, px = new Uint8Array(N * N * 4), period = [4, 8, 16, 32];
      for (let c = 0; c < 4; c++) {
        const grids = period.map((n, o) => Float32Array.from({ length: n * n }, (_, i) => hash(i * 1.31 + o * 97.7 + c * 331.1)));
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          let s = 0, a = 0.5;
          period.forEach((n, o) => {
            const u = x / N * n, v = y / N * n, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j, F = f * f * (3 - 2 * f), G = g * g * (3 - 2 * g), t = grids[o];
            const at = (p, q) => t[((j + q) % n) * n + (i + p) % n];
            s += a * lerp(lerp(at(0, 0), at(1, 0), F), lerp(at(0, 1), at(1, 1), F), G);
            a *= 0.5;
          });
          px[(y * N + x) * 4 + c] = clamp((s / 0.9375 - 0.5) * 1.7 + 0.5, 0, 1) * 255;
        }
      }
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    }

    _buildTerrainMesh(canyonX0, canyonX1) {
      const gl = this.gl, world = this.world, NX = world.kelp ? 160 : 300, NZ = world.kelp ? 76 : 150, near = world.kelp ? 1250 : 0;
      const height = (X, D) => world.height(X, D, canyonX0, canyonX1);
      const verts = new Float32Array((NX + 1) * (NZ + 1) * 7);
      const posAt = (ix, iz) => {
        const u = ix / NX, v = iz / NZ;
        const D = lerp(world.kelp ? 1080.0 : 760.0, 8400.0, v * v);      // the others also fill the foot of a tall picture
        const halfSpan = 3400.0 + D * 0.72;
        const X = X0 + (u - 0.5) * 2.0 * halfSpan;
        return [X, height(X, D), D];
      };
      let k = 0;
      for (let iz = 0; iz <= NZ; iz++) for (let ix = 0; ix <= NX; ix++) {
        const [X, Y, D] = posAt(ix, iz);
        const eps = 36.0;
        const yL = height(X - eps, D);
        const yR = height(X + eps, D);
        const yB = height(X, Math.max(near, D - eps));
        const yF = height(X, D + eps);
        // Upward normal in metric space has negative Y!
        const nx = (yR - yL) / (2 * eps), ny = -1.0, nz = (yF - yB) / (2 * eps);
        const nl = Math.hypot(nx, ny, nz);
        const rock = world.rock(X, Y, D);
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
      this.oceanShafts = Array.from({ length: n }, (_, i) => [
        lerp(-120, 4950, (i + 0.5) / n) + (hash(i * 3.1) - 0.5) * 190, lerp(1850, 4700, hash(i * 7.7)), lerp(180, 460, hash(i * 5.3)), hash(i * 11.9) * TAU,
      ]);
      this.shaftVAO = gl.createVertexArray();
      gl.bindVertexArray(this.shaftVAO);
      const qbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qbo); gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      const ibo = this.shaftInstBuf = gl.createBuffer();
      const a = this.programs.shaft.a;
      gl.bindBuffer(gl.ARRAY_BUFFER, qbo); gl.enableVertexAttribArray(a.aQuad); gl.vertexAttribPointer(a.aQuad, 2, gl.FLOAT, false, 8, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ibo); gl.enableVertexAttribArray(a.aShaft); gl.vertexAttribPointer(a.aShaft, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(a.aShaft, 1);
      gl.bindVertexArray(null);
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
      this.propInstances = this.world.props.map(sp => {
        const D = metricD(sp.z);
        const X = X0 + (sp.wx - X0) * (D / FOCAL);
        const baseY = this.world.height(X, D, canyonX0, canyonX1) + (sp.sink || 55);
        return { tint: WHITE, ...sp, pos: [X, baseY, D], baseY: baseY - (sp.sink || 55) };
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

    // Loads the pictures and scanned rocks once. Every caller waits for the same load; a failed one can be tried again.
    ensureAssets() {
      if (this.ready || !this.renderer.gl2) return Promise.resolve();
      return this.assets ||= this._loadAssets().catch(err => { this.assets = null; throw err; });
    }

    _setTexture(name, tex) {
      if (this.textures[name]) this.gl.deleteTexture(this.textures[name]);
      this.textures[name] = tex;
    }

    async _loadAssets() {
      this.loading = true;
      try {
        const loadImg = url => new Promise((res, rej) => {
          const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error(`load ${url}`)); im.src = url;
        });
        const load = async ([name, file, repeat = true]) => this._setTexture(name, this._texFromImg(await loadImg(`assets/env/${file}`), repeat));
        // Ice and masonry have stand-ins: without them their worlds are plainer, not broken.
        const extra = Promise.all([["iceAlb", "ice_albedo.webp"], ["iceNR", "ice_nr.png"], ["ruinAlb", "ruin_albedo.webp"], ["ruinNR", "ruin_nr.png"]]
          .map(t => load(t).catch(err => console.warn(err.message))));
        await Promise.all([
          ["rockAlb", "kelp_rock_albedo.webp"], ["rockNR", "kelp_rock_nr.png"], ["sandAlb", "kelp_sand_albedo.webp"], ["sandNR", "kelp_sand_nr.png"],
          ["frond", "kelp_frond_atlas.png", false],
        ].map(load));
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
        await extra;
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
      const w = this.world;
      if (u.uSunDir) gl.uniform3fv(u.uSunDir, w.sun);
      if (u.uDomeDeep) {
        gl.uniform3fv(u.uDomeDeep, w.dome.deep);
        gl.uniform3fv(u.uDomeMid, w.dome.mid);
        gl.uniform3fv(u.uDomeZen, [w.dome.zen].flat().length === 3 ? w.dome.zen : [w.dome.zen, w.dome.zen, w.dome.zen]);
        if (u.uHalo) gl.uniform1f(u.uHalo, w.dome.halo);
        if (u.uOpen) gl.uniform1f(u.uOpen, w.kelp ? 0 : 1);
      }
      if (u.uWaveAmp) gl.uniform1f(u.uWaveAmp, w.wave);
      if (u.uCanopy) gl.uniform1f(u.uCanopy, w.canopy);
      if (u.uCausticNet) gl.uniform1f(u.uCausticNet, w.net || 0);
      if (u.uSkyGlow) gl.uniform1f(u.uSkyGlow, w.sky);
      if (u.uSarashi) gl.uniform1f(u.uSarashi, this.wash);
      if (u.uLamp) {
        gl.uniform4fv(u.uLamp, this.lampData);
        gl.uniform1i(u.uLampCount, this.lampCount);
        gl.uniform3fv(u.uLampCol, w.lampCol || WHITE);
      }
      if (u.uShaftDir) {
        gl.uniform3fv(u.uShaftDir, w.shafts.dir);
        gl.uniform4fv(u.uShaftCfg, w.shafts.cfg);
        gl.uniform3fv(u.uShaftTint, w.shafts.tint);
        gl.uniform1f(u.uShaftCone, w.shafts.cone);
      }
      if (u.uIceDeep) {
        gl.uniform3fv(u.uIceDeep, w.ice?.deep || WHITE);
        gl.uniform3fv(u.uIceGlow, w.ice?.glow || WHITE);
      }
      if (u.uNoise) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
        gl.uniform1i(u.uNoise, 3);
      }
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
          if (u.uPropTint) gl.uniform3fv(u.uPropTint, it.tint);
          if (u.uPropCoat) gl.uniform4fv(u.uPropCoat, this.world.coat || NO_COAT);
          gl.drawElements(gl.TRIANGLES, asset.count, asset.indexType, 0);
        }
      }
      gl.bindVertexArray(null);
      gl.disable(gl.CULL_FACE);
    }

    // Everything this world built for itself, into the shadow map or into the picture.
    _drawMeshes(cam3D, lightVP, t, shadowPass) {
      const gl = this.gl, prog = shadowPass ? this.programs.meshShadow : this.programs.mesh, u = prog.u;
      const run = this.meshes.filter(m => m.kind !== "glass" && (!shadowPass || m.casts));
      if (!run.length) return;
      gl.useProgram(prog.p);
      this._commonUniforms(prog, cam3D, lightVP, t, shadowPass);
      gl.disable(gl.CULL_FACE);
      for (const m of run) {
        if (!shadowPass) {
          const [alb, nr, scale] = { rock: ["rockAlb", "rockNR", 0.0019], ice: ["iceAlb", "iceNR", 0.0011], ruin: ["ruinAlb", "ruinNR", 0.0023] }[m.kind];
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures[alb]); gl.uniform1i(u.uAlb, 0);
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures[nr]); gl.uniform1i(u.uNR, 1);
          gl.uniform1f(u.uTexScale, scale);
          gl.uniform1f(u.uIce, m.kind === "ice" ? 1 : 0);
        }
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    }

    // Acrylic and whitewater: see-through, so they follow the animals.
    _drawVeils(cam3D, t) {
      const gl = this.gl, glass = this.meshes.filter(m => m.kind === "glass"), foam = this.foamCount && this.wash > 0.003;
      if (!glass.length && !foam) return;
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (glass.length) {
        const p = this.programs.glass;
        gl.useProgram(p.p);
        this._commonUniforms(p, cam3D, this.lightVP, t, false);
        for (const m of glass) { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0); }
      }
      if (foam) {
        const p = this.programs.foam;
        gl.useProgram(p.p);
        this._commonUniforms(p, cam3D, this.lightVP, t, false);
        gl.bindVertexArray(this.foamVAO);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.foamCount);
      }
      gl.bindVertexArray(null);
    }

    _drawKelp(cam3D, lightVP, t, shadowPass) {
      const gl = this.gl;
      if (!this.world.kelp) return;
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

    // Main render entry called from ReefRenderer.draw(scene) while one of the 3D worlds is shown.
    beginFrame(scene, cam3D) {
      const gl = this.gl, t = scene.time;
      this._syncCanyon();
      if (this.world.kelp) this._updateSwimmers(scene.fish);
      const w = this.world, want = w.foamy ? (lerp(w.foamFloor || 0, 1, this.sarashi)) * w.foamy : 0;
      this.wash += (want - this.wash) * (1 - Math.exp(-Math.max(0, scene.dt || 0) / 0.8));
      if (this.wash < 0.002) this.wash = 0;

      // Tight directional shadow frustum spanning visible scene + upstream kelp canopy margin
      const v = this.renderer.view;
      const cxWorld = v.x + v.w * 0.5;
      const center = [X0 + (cxWorld - X0) * 1.45, 760, 2900];
      const lightVP = makeLightVP(center, 2700, 2350, 2900, w.kelp ? SUN_DIR : w.sun);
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
      this._drawMeshes(cam3D, lightVP, t, true);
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

      // The other worlds stand mostly in front of their seabed: drawn first, they spare it the shading.
      if (!w.kelp) {
        this._drawMeshes(cam3D, lightVP, t, false);
        this._drawProps(cam3D, lightVP, t, false);
      }

      // 3a. Displaced PBR triplanar seabed terrain mesh
      const tp = this.programs.terrain, ground = w.terrain;
      gl.useProgram(tp.p);
      this._commonUniforms(tp, cam3D, lightVP, t, false);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures[ground.rock === "rock" ? "rockAlb" : ground.rock]); gl.uniform1i(tp.u.uRockAlb, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures[ground.rockN || "rockNR"]);  gl.uniform1i(tp.u.uRockNR, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.textures.sandAlb); gl.uniform1i(tp.u.uSandAlb, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.textures.sandNR);  gl.uniform1i(tp.u.uSandNR, 3);
      gl.uniform3fv(tp.u.uRockTint, ground.rockTint);
      gl.uniform3fv(tp.u.uSandTint, ground.sandTint);
      gl.uniform1f(tp.u.uTwoScale, ground.twoScale);
      gl.uniform1f(tp.u.uRockScale, ground.rockScale);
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
      if (w.kelp) this._drawProps(cam3D, lightVP, t, false);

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
      this._drawVeils(cam3D, t);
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
  KelpWorld3D.metricToSimY = metricToSimY;
  KelpWorld3D.groundAt = groundAt;
  KelpWorld3D.THEMES = THEME_KEYS;
  KelpWorld3D.terrainMetricY = terrainMetricY;
  KelpWorld3D.depthScale = depthScale;
  KelpWorld3D.metricD = metricD;
  KelpWorld3D.FOCAL = FOCAL;
  KelpWorld3D.X0 = X0;
  KelpWorld3D.Y0 = Y0;
  KelpWorld3D.Y_SURF = Y_SURF;
  window.KelpWorld3D = KelpWorld3D;
})();
