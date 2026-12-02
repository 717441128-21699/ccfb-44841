// 瓶型构造：外形由几段旋转曲面（直线母线→圆柱/圆锥/圆环，圆弧母线→球面片）拼成；
// 内壁剖面独立构造，基础壁厚 + 底部加厚 + 唇部加厚，做到壁厚各处不同。
import type { BottleParams, BottleSpec, PresetId, ProfileSegment, ViewCamera } from './types';
import { clamp } from './vec';

export const DEFAULT_PARAMS: BottleParams = {
  preset: 'cylinder',
  bodyR: 20,
  bodyH: 54,
  bulge: 0.35,
  wallT: 2.5,
  bottomExtra: 1.6,
  mouthExtra: 1.2,
  ior: 1.5,
};

export const PRESET_META: Record<PresetId, { name: string; desc: string }> = {
  cylinder: { name: '圆柱直筒瓶', desc: '直筒瓶身 + 束颈小口，解析校验的基准瓶型' },
  sphere: { name: '球形圆腹瓶', desc: '整球腹 + 短颈，球面折射解析校验基准' },
  meiping: { name: '梅瓶', desc: '小口丰肩、下腹内收，多段锥面拼接' },
  gourd: { name: '葫芦瓶', desc: '上下双球腹，两段球面旋转曲面拼接' },
};

const L = (r0: number, y0: number, r1: number, y1: number): ProfileSegment => ({
  kind: 'line', r0, y0, r1, y1,
});
const S = (yc: number, R: number, p0: number, p1: number): ProfileSegment => ({
  kind: 'sphere', yc, R, phiMin: p0, phiMax: p1,
});

function bounds(segs: ProfileSegment[]): { yMin: number; yMax: number; rMax: number } {
  let yMin = Infinity, yMax = -Infinity, rMax = 0;
  const consider = (r: number, y: number) => {
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y); rMax = Math.max(rMax, r);
  };
  for (const s of segs) {
    if (s.kind === 'line') {
      consider(s.r0, s.y0); consider(s.r1, s.y1);
    } else {
      consider(s.R, s.yc); // 赤道半径上界
      consider(0, s.yc + s.R * Math.cos(s.phiMin));
      consider(0, s.yc + s.R * Math.cos(s.phiMax));
      // 弧上最大 r 可能在 φ=π/2
      const lo = Math.min(s.phiMin, s.phiMax), hi = Math.max(s.phiMin, s.phiMax);
      if (lo <= Math.PI / 2 && hi >= Math.PI / 2) consider(s.R, s.yc);
    }
  }
  return { yMin, yMax, rMax };
}

/** 由可调参数构造完整瓶型 */
export function buildBottle(p: BottleParams): BottleSpec {
  const R = clamp(p.bodyR, 8, 45);
  const H = clamp(p.bodyH, 24, 120);
  const t = clamp(p.wallT, 0.8, 8);
  const be = clamp(p.bottomExtra, 0, 6);
  const me = clamp(p.mouthExtra, 0, 5);
  const ior = clamp(p.ior, 1.25, 2.0);
  const bulge = clamp(p.bulge, 0, 1);

  let outer: ProfileSegment[] = [];
  let inner: ProfileSegment[] = [];

  if (p.preset === 'cylinder') {
    const yBot = -H / 2 - 3;          // 外底平面
    const yBodyLo = -H / 2 + 2;       // 瓶身直筒下沿
    const yBodyHi = H / 2 - 2;        // 瓶身直筒上沿（肩起点）
    const rn = R * 0.34;              // 颈外半径
    const ySh = H / 2 + 11;           // 肩终点 / 颈起点
    const yNeckTop = H / 2 + 21;      // 颈顶
    const yTop = H / 2 + 23.5;        // 口沿顶面
    const rLip = rn + 2.6 + me * 0.6; // 口沿外撇
    const rOpen = Math.max(2.5, rn - t - me * 0.35); // 内口半径

    // 鼓腹曲线：两端半径恒为 R 与底角/肩相接，中部随 bulge 外鼓，密采样为多段旋转面
    const bodyOuter = bulgedBody(R, yBodyLo, yBodyHi, bulge, 0);
    const bodyInner = bulgedBody(R, yBodyLo, yBodyHi, bulge, t);

    // 外壁：底平面 → 底圆角 → 鼓腹身 → 肩 → 颈 → 口沿撇 → 口沿顶面环
    outer = [
      L(0, yBot, R * 0.72, yBot),
      L(R * 0.72, yBot, R, yBodyLo),
      ...bodyOuter,
      L(R, yBodyHi, rn, ySh),
      L(rn, ySh, rn, yNeckTop),
      L(rn, yNeckTop, rLip, yTop - 1.5),
      L(rLip, yTop - 1.5, rLip, yTop),
      L(rLip, yTop, rOpen, yTop),
    ];
    // 内壁：内底平面（加厚抬升）→ 内底角 → 鼓腹内腔 → 内肩 → 内颈 → 内口
    const yBotIn = yBot + t + be;
    const Ri = R - t;
    const riN = Math.max(2, rn - t);
    inner = [
      L(0, yBotIn, Math.max(1, R * 0.72 - t), yBotIn),
      L(Math.max(1, R * 0.72 - t), yBotIn, Ri, yBodyLo),
      ...bodyInner,
      L(Ri, yBodyHi, riN, ySh),
      L(riN, ySh, riN, yTop),
    ];
  } else if (p.preset === 'sphere') {
    // 球形腹：外球半径 R，球心略偏下；顶部收短颈
    const Rs = R;
    const yc = -1;
    const phiLo = Math.acos(clamp((H / 2 - 2 - yc) / Rs, -1, 1)); // 上端 φ 小
    const phiHi = Math.acos(clamp((-H / 2 + 2 - yc) / Rs, -1, 1)); // 下端 φ 大
    const yBodyTop = yc + Rs * Math.cos(phiLo);
    const yBot = yc + Rs * Math.cos(phiHi) - 2;
    const rn = R * 0.3;
    const ySh = yBodyTop + 10;
    const yNeckTop = ySh + 10;
    const yTop = yNeckTop + 2.5;
    const rLip = rn + 2.4 + me * 0.6;
    const rOpen = Math.max(2.5, rn - t - me * 0.35);

    outer = [
      S(yc, Rs, phiLo, phiHi),                 // 球腹
      L(Rs * Math.sin(phiLo), yBodyTop, rn, ySh), // 球顶→颈肩
      L(rn, ySh, rn, yNeckTop),
      L(rn, yNeckTop, rLip, yTop - 1.5),
      L(rLip, yTop - 1.5, rLip, yTop),
      L(rLip, yTop, rOpen, yTop),
      L(0, yBot, Rs * 0.5, yBot),              // 底足平面（托住球底）
      L(Rs * 0.5, yBot, Rs * Math.sin(phiHi), yc + Rs * Math.cos(phiHi)),
    ];
    const Ri = Rs - t;
    const phiLoIn = Math.acos(clamp((yBodyTop - t * 0.5 - yc) / Ri, -1, 1));
    const phiHiIn = Math.acos(clamp((-H / 2 + 2 + t + be - yc) / Ri, -1, 1));
    const yBotIn = yBot + t + be;
    const riN = Math.max(2, rn - t);
    inner = [
      S(yc, Ri, phiLoIn, phiHiIn),
      L(Ri * Math.sin(phiLoIn), yc + Ri * Math.cos(phiLoIn), riN, ySh + t * 0.3),
      L(riN, ySh + t * 0.3, riN, yTop),
      L(0, yBotIn, Math.max(1, Rs * 0.5 - t), yBotIn),
    ];
  } else if (p.preset === 'meiping') {
    // 梅瓶：小口、短颈、丰肩、腹下收、圈足
    const yBot = -H / 2 - 2;
    const yFoot = yBot + 4;
    const yLow = -H * 0.28;     // 下腹最收处附近
    const yMax = H * 0.18;      // 肩最丰处
    const yShoulderEnd = H / 2 - 6;
    const yNeckTop = H / 2 + 6;
    const yTop = H / 2 + 8.5;
    const rFoot = R * 0.52;
    const rLow = R * 0.62;
    const rMax = R;
    const rn = R * 0.2;
    const rLip = rn + 2 + me * 0.5;
    const rOpen = Math.max(2, rn - t - me * 0.3);

    // bulge 控制肩部圆弧化：>0 时在丰肩段插入球面弧近似（用两段直线逼近的弧段改用 sphere）
    outer = [
      L(0, yBot, rFoot, yBot),
      L(rFoot, yBot, rFoot, yFoot),
      L(rFoot, yFoot, rLow, yLow),                 // 圈足→下腹
      L(rLow, yLow, rMax, yMax),                   // 下腹→丰肩
      bulge > 0.05
        ? shoulderArc(rMax, yMax, R * (0.9 + 0.2 * bulge), yShoulderEnd, rn)
        : L(rMax, yMax, rn, yShoulderEnd),         // 丰肩→颈
      L(rn, yShoulderEnd, rn, yNeckTop),
      L(rn, yNeckTop, rLip, yTop - 1.5),
      L(rLip, yTop - 1.5, rLip, yTop),
      L(rLip, yTop, rOpen, yTop),
    ];
    const tB = t + be;
    const riFoot = Math.max(1.5, rFoot - t);
    const riLow = Math.max(2, rLow - t);
    const riMax = rMax - t;
    const riN = Math.max(1.8, rn - t);
    inner = [
      L(0, yBot + tB, riFoot, yBot + tB),
      L(riFoot, yBot + tB, riFoot, yFoot + t * 0.5),
      L(riFoot, yFoot + t * 0.5, riLow, yLow + t * 0.3),
      L(riLow, yLow + t * 0.3, riMax, yMax - t * 0.2),
      L(riMax, yMax - t * 0.2, riN, yShoulderEnd + t * 0.3),
      L(riN, yShoulderEnd + t * 0.3, riN, yTop),
    ];
  } else {
    // 葫芦瓶：下腹大球 + 上腹小球 + 颈口
    const R1 = R;
    const R2 = R * 0.52;
    const y1c = -H * 0.22;                 // 下球心
    const y2c = H * 0.26;                 // 上球心
    const yBot = y1c - R1 - 2;
    const yTop = y2c + R2 + 9;
    const rn = R * 0.17;
    const rLip = rn + 2 + me * 0.5;
    const rOpen = Math.max(1.8, rn - t - me * 0.3);

    const phi1Lo = Math.acos(clamp((y1c + R1 * 0.55 - y1c) / R1, -1, 1)); // 上连接口
    const phi1Hi = Math.PI;
    const phi2Lo = 0;
    const phi2Hi = Math.acos(clamp((y2c - R2 * 0.55 - y2c) / R2, -1, 1)); // 下连接口
    const yJoin1 = y1c + R1 * Math.cos(phi1Lo);
    const yJoin2 = y2c + R2 * Math.cos(phi2Hi);

    outer = [
      S(y1c, R1, phi1Lo, phi1Hi),            // 下球腹
      L(0, yBot, R1 * 0.45, yBot),           // 底足
      L(R1 * 0.45, yBot, R1 * Math.sin(phi1Hi), y1c + R1 * Math.cos(phi1Hi)),
      L(R1 * Math.sin(phi1Lo), yJoin1, R2 * Math.sin(phi2Hi), yJoin2), // 束腰连接
      S(y2c, R2, phi2Lo, phi2Hi),            // 上球腹
      L(0, y2c + R2, rn, y2c + R2 + 4),      // 球顶→颈
      L(rn, y2c + R2 + 4, rn, yTop - 2),
      L(rn, yTop - 2, rLip, yTop - 0.5),
      L(rLip, yTop - 0.5, rLip, yTop),
      L(rLip, yTop, rOpen, yTop),
    ];
    const Ri1 = R1 - t, Ri2 = R2 - t;
    const phi1LoIn = Math.acos(clamp(0.55 * R1 / Ri1, -1, 1));
    const phi2HiIn = Math.acos(clamp(-0.55 * R2 / Ri2, -1, 1));
    const yBotIn = yBot + t + be;
    const riN = Math.max(1.6, rn - t);
    inner = [
      S(y1c, Ri1, phi1LoIn, Math.PI),
      L(0, yBotIn, Math.max(1, R1 * 0.45 - t), yBotIn),
      L(Ri1 * Math.sin(phi1LoIn), y1c + Ri1 * Math.cos(phi1LoIn),
        Ri2 * Math.sin(phi2HiIn), y2c + Ri2 * Math.cos(phi2HiIn)),
      S(y2c, Ri2, 0, phi2HiIn),
      L(Ri2 * Math.sin(0), y2c + Ri2, riN, yTop),
      L(riN, y2c + R2 + 4, riN, yTop),
    ];
  }

  const ob = bounds(outer);
  const ib = bounds(inner);
  return {
    id: p.preset,
    name: PRESET_META[p.preset].name,
    ior,
    outer,
    inner,
    innerYMin: ib.yMin,
    innerYMax: ib.yMax,
    outerYMin: ob.yMin,
    outerYMax: ob.yMax,
    outerRMax: ob.rMax,
  };
}

/**
 * 鼓腹主体：r(y) = R + bulge*R*0.28*(1-(y/ye)^2)，端点 y=±ye 处 r=R。
 * 密采样为 K 段直线母线（旋转后为多段圆锥面），段间法线变化很小，
 * 既满足“几段旋转曲面拼成”，又保证映射连续。wallOffset 为内壁径向壁厚。
 */
export function bulgedBody(
  R: number, yLo: number, yHi: number, bulge: number, wallOffset: number,
  K = 22,
): ProfileSegment[] {
  if (bulge <= 0.001) {
    return [L(R - wallOffset, yLo, R - wallOffset, yHi)];
  }
  const yc = (yLo + yHi) / 2;
  const ye = (yHi - yLo) / 2;
  const segs: ProfileSegment[] = [];
  let prevR = R - wallOffset;
  let prevY = yLo;
  for (let k = 1; k <= K; k++) {
    const y = yLo + ((yHi - yLo) * k) / K;
    const yn = (y - yc) / ye;
    const belly = bulge * R * 0.28 * Math.max(0, 1 - yn * yn);
    const r = Math.max(1.5, R + belly - wallOffset);
    segs.push(L(prevR, prevY, r, y));
    prevR = r;
    prevY = y;
  }
  return segs;
}

/** 用一段球面弧近似梅瓶丰肩（弧心在轴上，半径取过渡曲率） */
function shoulderArc(
  rMax: number, yMax: number, arcR: number, yEnd: number, rEnd: number,
): ProfileSegment {
  // 找一个轴上球心 yc，使球同时经过 (rMax,yMax) 与 (rEnd,yEnd) 附近：
  // 简化：球心取 yMax - sqrt(arcR² - rMax²)，弧段从 φ≈π/2 附近到上端点。
  const yc = yMax - Math.sqrt(Math.max(1, arcR * arcR - rMax * rMax));
  const R = arcR;
  const phiStart = Math.atan2(rMax, yMax - yc);
  const phiEnd = Math.atan2(rEnd, yEnd - yc);
  return S(yc, R, Math.min(phiStart, phiEnd), Math.max(phiStart, phiEnd));
}

/** 标准正面相机：距离固定 130mm，取景高度包住瓶高并留 8% 边距 */
export function canonicalCamera(spec: BottleSpec, distance = 130): ViewCamera {
  const height = spec.outerYMax - spec.outerYMin;
  const viewHeight = height * 1.1;
  const fovK = viewHeight / (2 * distance);
  return {
    eye: [0, 0, distance],
    distance,
    fovK,
    viewHeight,
  };
}

/**
 * 验收/测试用最小圆柱瓶：外壁半径 Ro、内壁半径 Ri=Ro-t 的两段同轴圆柱面，
 * 轴向范围足够覆盖测试视线。这是“圆柱形瓶子按折射定律解析计算”的基准。
 */
export function makeCylinderSpec(opts: {
  outerR: number;
  wallT: number;
  ior: number;
  halfHeight?: number;
}): BottleSpec {
  const { outerR: Ro, wallT: t, ior } = opts;
  const hh = opts.halfHeight ?? 60;
  const Ri = Ro - t;
  return {
    id: 'test-cylinder',
    name: '解析基准圆柱',
    ior,
    outer: [L(Ro, -hh, Ro, hh)],
    inner: [L(Ri, -hh, Ri, hh)],
    innerYMin: -hh,
    innerYMax: hh,
    outerYMin: -hh,
    outerYMax: hh,
    outerRMax: Ro,
  };
}

/** 验收/测试用最小同心球瓶 */
export function makeSphereSpec(opts: {
  outerR: number;
  wallT: number;
  ior: number;
}): BottleSpec {
  const { outerR: Ro, wallT: t, ior } = opts;
  const Ri = Ro - t;
  return {
    id: 'test-sphere',
    name: '解析基准球',
    ior,
    outer: [S(0, Ro, 0, Math.PI)],
    inner: [S(0, Ri, 0, Math.PI)],
    innerYMin: -Ri,
    innerYMax: Ri,
    outerYMin: -Ro,
    outerYMax: Ro,
    outerRMax: Ro,
  };
}
