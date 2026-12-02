// WebGL2 全屏光线追踪着色器。
// 求交/斯涅尔折射/UV 约定与 src/core/geometry.ts、src/core/vec.ts 逐式对应，
// 由 scripts/browser-check.mjs 在真实浏览器里把 GPU 落点与解析解对照（≤0.1mm）。

export const MAX_SEG = 40;

export const VERTEX_SHADER = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vNdc;
out vec4 fragColor;

uniform vec2 uResolution;
uniform vec3 uCamEye;
uniform float uFovK;
uniform float uAspect;
uniform mat3 uRot;      // 瓶体局部 → 世界（列主序）
uniform mat3 uRotInv;   // 世界 → 瓶体局部
uniform float uIor;
uniform float uInnerYMin;
uniform float uInnerYMax;

uniform int uOuterCount;
uniform int uInnerCount;
uniform vec4 uOuterSeg[${MAX_SEG}];
uniform float uOuterKind[${MAX_SEG}];
uniform vec4 uInnerSeg[${MAX_SEG}];
uniform float uInnerKind[${MAX_SEG}];

uniform sampler2D uPaint;
uniform float uShowMask;     // 1 = 全反射区域红色斜纹标注
uniform float uShowEffects;  // 1 = 反光/高光/吸收叠加；0 = 纯折射画稿
uniform float uDebugMode;    // 1 = 输出内壁落点浮点编码（离屏 FBO 校验用）

const float PI = 3.141592653589793;
const float EPS = 1e-7;

bool quadraticRoots(float A, float B, float C, out float t0, out float t1) {
  if (abs(A) < 1e-12) {
    if (abs(B) < 1e-12) return false;
    t0 = -C / B; t1 = t0;
    return true;
  }
  float disc = B * B - 4.0 * A * C;
  // float32 在近相切/大 t 时判别式有舍入误差，按系数量级给相对容差，小负判别式钳为 0
  float tol = 1e-4 * max(1.0, B * B);
  if (disc < -tol) return false;
  float d = sqrt(max(0.0, disc));
  float q = -0.5 * (B + (B >= 0.0 ? d : -d));
  if (abs(q) > 1e-15) { t0 = q / A; t1 = C / q; }
  else { t0 = (-B + d) / (2.0 * A); t1 = (-B - d) / (2.0 * A); }
  return true;
}

// 与 CPU refract() 同式：法线统一到 dot(I,N)<=0，返回折射方向，TIR 时 tir=true
vec3 snellRefract(vec3 I, vec3 N, float eta, out bool tir) {
  vec3 n = N;
  float c = dot(I, n);
  if (c > 0.0) { n = -n; c = -c; }
  float sin2t = eta * eta * (1.0 - c * c);
  if (sin2t > 1.0 + 1e-12) { tir = true; return vec3(0.0); }
  float cost = sqrt(max(0.0, 1.0 - sin2t));
  float k = eta * c + cost;
  tir = false;
  return eta * I - k * n;
}

bool intersectSegment(vec3 ro, vec3 rd, int i, bool isOuter,
                      out float hitT, out vec3 hitP, out vec3 hitN) {
  float kind = isOuter ? uOuterKind[i] : uInnerKind[i];
  vec4 s = isOuter ? uOuterSeg[i] : uInnerSeg[i];

  if (kind < 0.5) {
    // 直线母线：s=(r0,y0,r1,y1)，旋转为圆柱/圆锥/圆环
    float r0 = s.x, y0 = s.y, r1 = s.z, y1 = s.w;
    float dy = y1 - y0;
    if (abs(dy) < 1e-10) {
      if (abs(rd.y) < 1e-12) return false;
      float t = (y0 - ro.y) / rd.y;
      if (t <= EPS) return false;
      vec3 p = ro + t * rd;
      float r = length(p.xz);
      if (r < min(r0, r1) - 1e-6 || r > max(r0, r1) + 1e-6) return false;
      hitT = t; hitP = p;
      hitN = rd.y > 0.0 ? vec3(0.0, -1.0, 0.0) : vec3(0.0, 1.0, 0.0);
      return true;
    }
    float dr = r1 - r0;
    float a = dr / dy;
    float b = r0 - a * y0;
    float cy = a * ro.y + b;
    float A = rd.x * rd.x + rd.z * rd.z - a * a * rd.y * rd.y;
    float B = 2.0 * (ro.x * rd.x + ro.z * rd.z - a * rd.y * cy);
    float C = ro.x * ro.x + ro.z * ro.z - cy * cy;
    float t0, t1;
    if (!quadraticRoots(A, B, C, t0, t1)) return false;
    float ts[2]; ts[0] = t0; ts[1] = t1;
    bool found = false; float best = 1e30;
    for (int k = 0; k < 2; k++) {
      float t = ts[k];
      if (!(t > EPS)) continue;
      float y = ro.y + t * rd.y;
      float lambda = (y - y0) / dy;
      if (lambda < -1e-4 || lambda > 1.0 + 1e-4) continue;
      float lam = clamp(lambda, 0.0, 1.0);
      float rAt = r0 + dr * lam;
      vec3 p = ro + t * rd;
      if (abs(length(p.xz) - rAt) > 1e-3) continue;
      float L = sqrt(dr * dr + dy * dy);
      float nrM = dy / L;
      float nyM = -dr / L;
      float theta = atan(p.x, p.z);
      vec3 n = normalize(vec3(nrM * sin(theta), nyM, nrM * cos(theta)));
      if (t < best) { best = t; hitT = t; hitP = p; hitN = n; found = true; }
    }
    return found;
  } else {
    // 圆弧母线（球面片）：s=(yc,R,phiMin,phiMax)
    float yc = s.x, R = s.y;
    float pmin = min(s.z, s.w), pmax = max(s.z, s.w);
    vec3 oc = ro - vec3(0.0, yc, 0.0);
    float A = dot(rd, rd);
    float B = 2.0 * dot(oc, rd);
    float C = dot(oc, oc) - R * R;
    float t0, t1;
    if (!quadraticRoots(A, B, C, t0, t1)) return false;
    float ts[2]; ts[0] = t0; ts[1] = t1;
    bool found = false; float best = 1e30;
    for (int k = 0; k < 2; k++) {
      float t = ts[k];
      if (!(t > EPS)) continue;
      vec3 p = ro + t * rd;
      float r = length(p.xz);
      float phi = atan(r, p.y - yc);
      if (phi < pmin - 1e-4 || phi > pmax + 1e-4) continue;
      vec3 n = normalize(p - vec3(0.0, yc, 0.0));
      if (t < best) { best = t; hitT = t; hitP = p; hitN = n; found = true; }
    }
    return found;
  }
}

bool intersectProfile(vec3 ro, vec3 rd, bool isOuter, int count,
                      out float bestT, out vec3 bestP, out vec3 bestN) {
  bool any = false; bestT = 1e30;
  for (int i = 0; i < ${MAX_SEG}; i++) {
    if (i >= count) break;
    float t; vec3 p, n;
    if (intersectSegment(ro, rd, i, isOuter, t, p, n)) {
      if (t < bestT) { bestT = t; bestP = p; bestN = n; any = true; }
    }
  }
  return any;
}

// 程序化摄影棚环境（用于玻璃反光与 TIR 反射）
vec3 envColor(vec3 d) {
  float y = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 bottom = vec3(0.62, 0.66, 0.70);
  vec3 top = vec3(0.93, 0.94, 0.95);
  vec3 col = mix(bottom, top, smoothstep(0.0, 1.0, y));
  // 主柔光箱（左上前）
  float box1 = smoothstep(0.86, 0.97, dot(d, normalize(vec3(-0.55, 0.75, 0.55))));
  col += vec3(1.0, 0.98, 0.94) * box1 * 1.15;
  // 次柔光箱（右）
  float box2 = smoothstep(0.90, 0.985, dot(d, normalize(vec3(0.75, 0.25, 0.45))));
  col += vec3(0.90, 0.95, 1.0) * box2 * 0.8;
  // 顶部条光
  float strip = smoothstep(0.93, 0.995, dot(d, normalize(vec3(0.05, 0.98, 0.18))));
  col += vec3(1.0) * strip * 0.9;
  // 背景暖色反弹（下方）
  col += vec3(0.10, 0.07, 0.04) * smoothstep(-0.6, 0.2, -d.y);
  return col;
}

float fresnelSchlick(float cosTheta, float n1, float n2) {
  float r0 = ((n1 - n2) / (n1 + n2));
  r0 *= r0;
  float c = clamp(cosTheta, 0.0, 1.0);
  return r0 + (1.0 - r0) * pow(1.0 - c, 5.0);
}

float specLight(vec3 N, vec3 V, vec3 L, float shin) {
  vec3 H = normalize(L + V);
  return pow(max(dot(N, H), 0.0), shin);
}

void main() {
  vec2 ndc = vNdc; // 全屏三角形顶点已在 clip 空间，vNdc 即 [-1,1]
  vec3 dW = normalize(vec3(ndc.x * uFovK * uAspect, ndc.y * uFovK, -1.0));
  vec3 eW = uCamEye;

  // 世界光线 → 瓶体局部光线（转瓶 = 瓶体相对固定相机旋转）
  vec3 ro = uRotInv * eW;
  vec3 rd = normalize(uRotInv * dW);

  float tA; vec3 A, nA;
  if (!intersectProfile(ro, rd, true, uOuterCount, tA, A, nA)) {
    vec3 bg = envColor(dW) * 0.92;
    // 背景径向暗角
    float vig = 1.0 - smoothstep(0.35, 1.35, length(ndc * vec2(uAspect, 1.0)));
    bg *= 0.82 + 0.18 * vig;
    fragColor = vec4(bg, 1.0);
    return;
  }

  // 外壁折射：空气 → 玻璃
  bool tirOuter;
  vec3 dg = snellRefract(rd, nA, 1.0 / uIor, tirOuter);
  if (tirOuter) {
    // 理论上空气→玻璃不会 TIR，兜底按反射处理
    vec3 nW = normalize(uRot * nA);
    vec3 V = -dW;
    vec3 nS = dot(nW, V) < 0.0 ? -nW : nW;
    vec3 refl = envColor(reflect(dW, nS));
    fragColor = vec4(refl, 1.0);
    return;
  }

  // 玻璃内传播 → 内壁交点 B
  vec3 go = A + dg * 1e-5;
  float tB; vec3 B, nB;
  bool hitInner = intersectProfile(go, dg, false, uInnerCount, tB, B, nB);
  if (!hitInner) {
    fragColor = vec4(envColor(dg) * 0.8, 1.0);
    return;
  }

  // 内壁图表 UV（与 CPU pointToChartUV 一致；cv=0 对应瓶口/图表首行）
  float theta = atan(B.x, B.z);
  float u = 0.5 + theta / (2.0 * PI);
  float cv = clamp((uInnerYMax - B.y) / (uInnerYMax - uInnerYMin), 0.0, 1.0);
  vec2 uv = vec2(clamp(u, 0.0, 1.0), cv);
  vec3 paint = texture(uPaint, uv).rgb;
  float glassPath = length(B - A);

  // 内壁折射：玻璃 → 空腔空气（TIR 判定）
  bool tirInner;
  vec3 dAir = snellRefract(dg, nB, uIor, tirInner);

  // 调试模式：把局部内壁落点与 TIR 标志写入浮点目标，供浏览器自动化对照解析解
  if (uDebugMode > 0.5) {
    fragColor = vec4(B, tirInner ? 1.0 : 0.0);
    return;
  }

  // 世界空间法线 / 视线
  vec3 nAW = normalize(uRot * nA);
  vec3 nBW = normalize(uRot * nB);
  vec3 V = -dW;
  vec3 nShade = dot(nAW, V) < 0.0 ? -nAW : nAW;
  float cosV = clamp(dot(V, nShade), 0.0, 1.0);
  float F = fresnelSchlick(cosV, 1.0, uIor);

  if (uShowEffects < 0.5) {
    // 纯折射画稿模式（与 CPU 正向渲染口径一致）
    if (tirInner) {
      fragColor = vec4(vec3(0.55, 0.12, 0.10), 1.0);
    } else {
      fragColor = vec4(paint, 1.0);
    }
    return;
  }

  // 玻璃吸收（厚壁略带青色调）
  float absorb = clamp(glassPath / 14.0, 0.0, 1.0);
  vec3 tint = mix(vec3(1.0), vec3(0.90, 0.97, 0.95), absorb * 0.55);

  vec3 col;
  if (tirInner) {
    // 全反射：看不到内壁画，呈现玻璃内反射的环境与高光
    vec3 dGW = normalize(uRot * dg);
    vec3 nBShade = dot(nBW, dGW) > 0.0 ? -nBW : nBW;
    vec3 reflDir = reflect(dGW, nBShade);
    vec3 reflCol = envColor(reflDir);
    col = mix(reflCol, vec3(0.72, 0.78, 0.80), 0.25);
    // 内壁 TIR 处的强高光
    vec3 L1 = normalize(vec3(-0.5, 0.8, 0.6));
    col += vec3(1.0) * specLight(nBShade, V, L1, 180.0) * 1.4;
    if (uShowMask > 0.5) {
      // 红色斜纹标注禁画区（屏幕空间 hatch，随转动连续）
      float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) * 0.09));
      vec3 warn = vec3(0.85, 0.16, 0.12);
      col = mix(col, warn, 0.28 + 0.30 * hatch);
      col = mix(col, vec3(1.0, 0.85, 0.7), hatch * 0.10);
    }
  } else {
    // 透射：画稿经两次折射后的颜色
    vec3 transmitted = paint * tint * (1.0 - F * 0.8);
    // 外壁环境反光（菲涅尔）
    vec3 reflDir = reflect(dW, nShade);
    vec3 reflCol = envColor(reflDir);
    col = transmitted + reflCol * F * 0.95;
    // 外壁高光（多盏摄影棚灯，Blinn-Phong）
    vec3 L1 = normalize(vec3(-0.55, 0.78, 0.55));
    vec3 L2 = normalize(vec3(0.75, 0.25, 0.5));
    vec3 L3 = normalize(vec3(0.1, 0.95, -0.35));
    float s1 = specLight(nShade, V, L1, 220.0);
    float s2 = specLight(nShade, V, L2, 140.0);
    float s3 = specLight(nShade, V, L3, 300.0);
    col += vec3(1.0, 0.99, 0.96) * s1 * 1.5;
    col += vec3(0.92, 0.96, 1.0) * s2 * 0.7;
    col += vec3(1.0) * s3 * 0.9;
    // 边缘菲涅尔增亮（厚玻璃轮廓）
    col += reflCol * pow(1.0 - cosV, 3.0) * 0.25;
    // 若开启标注，在有效区边缘附近不做红色（TIR 已单独处理）
  }

  // 轻微曝光与截断
  col = col / (1.0 + col * 0.12);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
