// 内画鼻烟壶折射模拟 · 核心数据类型
// 所有长度单位均为毫米(mm)，时间单位为毫秒(ms)。
// 坐标系：瓶身旋转轴为 Y 轴，瓶体中心位于原点；
// 正面观察者位于 +Z 方向，朝 -Z 看；X 轴向右，Y 轴向上。

/** 三维向量（长度单位 mm，方向向量应为单位向量） */
export type Vec3 = readonly [number, number, number];

/**
 * 母线（meridian）上的直线段，绕 Y 轴旋转生成圆柱 / 圆锥 / 圆台 / 平面圆环。
 * 端点为母线平面内的 (r, y)：r 是到 Y 轴的距离，y 是轴向坐标。
 */
export interface LineSegment {
  kind: 'line';
  r0: number;
  y0: number;
  r1: number;
  y1: number;
}

/**
 * 母线上的圆弧段，圆心在旋转轴上 (r=0, y=yc)，半径 R。
 * 绕 Y 轴旋转生成球面片。phi 为母线角：
 *   母线上点 Q = (R*sin(phi), yc + R*cos(phi))，phi∈[0,π] 取右半支(r≥0)。
 *   phi=0 为球顶(轴上)，phi=π/2 为赤道(r=R)，phi=π 为球底(轴上)。
 * 弧段取 phi∈[phiMin, phiMax]（自动按从小到大处理）。
 */
export interface SphereSegment {
  kind: 'sphere';
  yc: number;
  R: number;
  phiMin: number;
  phiMax: number;
}

export type ProfileSegment = LineSegment | SphereSegment;

/** 瓶型完整描述：外壁段列表与内壁段列表相互独立（壁厚可各处不同） */
export interface BottleSpec {
  id: string;
  name: string;
  /** 玻璃折射率（相对空气，空气取 1.0） */
  ior: number;
  outer: ProfileSegment[];
  inner: ProfileSegment[];
  /** 内壁纹理 V 坐标使用的轴向范围（mm），由 inner 段包络得到 */
  innerYMin: number;
  innerYMax: number;
  /** 外壁轴向包络（用于取景） */
  outerYMin: number;
  outerYMax: number;
  /** 外壁最大半径（用于取景） */
  outerRMax: number;
}

/** 用户可调的瓶型参数 */
export interface BottleParams {
  preset: PresetId;
  /** 瓶身主半径 mm */
  bodyR: number;
  /** 瓶身主体轴向半高相关参数 mm（腹段长度） */
  bodyH: number;
  /** 鼓腹程度 0=直筒 1=整球弧 */
  bulge: number;
  /** 基础壁厚 mm */
  wallT: number;
  /** 底部额外加厚 mm */
  bottomExtra: number;
  /** 瓶口/唇部额外加厚 mm */
  mouthExtra: number;
  /** 玻璃折射率 */
  ior: number;
}

export type PresetId = 'cylinder' | 'sphere' | 'meiping' | 'gourd';

/** 标准正面相机（画稿坐标 → 视线）的参数 */
export interface ViewCamera {
  /** 眼睛位置 */
  eye: Vec3;
  /** 相机到原点(瓶中心)的距离，眼睛在 +Z 轴上 */
  distance: number;
  /** tan(垂直半 fov)；正方形画稿宽高比 1，水平方向同值 */
  fovK: number;
  /** 取景世界高度（z=0 平面处）mm */
  viewHeight: number;
}

/** 一条视线的追踪结果 */
export interface RayTrace {
  /** 是否命中外壁 */
  hitOuter: boolean;
  /** 外壁交点 A */
  outerPoint: Vec3 | null;
  /** 外壁外法线（指向玻璃外部） */
  outerNormal: Vec3 | null;
  /** 外壁处折射后玻璃内方向（单位向量） */
  glassDir: Vec3 | null;
  /** 是否命中内壁 */
  hitInner: boolean;
  /** 内壁交点 B（即看到的内壁画点） */
  innerPoint: Vec3 | null;
  /** 内壁外法线（对内腔而言朝向空腔；在本模型中指向玻璃一侧） */
  innerNormal: Vec3 | null;
  /** 内壁处玻璃→空气折射后的方向；全反射时为 null */
  innerAirDir: Vec3 | null;
  /** 内壁处是否发生全反射 */
  tir: boolean;
  /** 全反射发生的界面 */
  tirAt: 'none' | 'outer' | 'inner';
  /** 玻璃内光程 |A-B| mm（用于吸收着色） */
  glassPath: number;
  /** 外壁入射角（相对法线，弧度） */
  outerIncidence: number;
  /** 内壁入射角（玻璃内相对法线，弧度） */
  innerIncidence: number;
}

/** 内壁图表(unwrap)坐标：u∈[0,1] 环绕一周，正面 θ=0 对应 u=0.5；
 *  cv∈[0,1] 为图表行坐标，cv=0 对应瓶口/顶部(ImageData 第 0 行)，cv=1 对应瓶底 */
export interface ChartUV {
  u: number;
  cv: number;
  theta: number;
}

/** 反推任务输入 */
export interface ReverseInput {
  /** 已合成的正面画稿（画布坐标，第 0 行在顶部） */
  artWidth: number;
  artHeight: number;
  artData: Uint8ClampedArray | Uint8Array;
  spec: BottleSpec;
  camera: ViewCamera;
  /** 输出内壁图表分辨率（默认与画稿同尺寸） */
  chartWidth: number;
  chartHeight: number;
  /** 反推用的正向 warp 网格密度（每轴节点间隔数，节点数 G+1） */
  gridK?: number;
  /** 若 >0，反推完成后在 worker 内做该分辨率的正向往返校验 */
  roundtripSize?: number;
  /** 图表底色（未被画稿覆盖处，如瓷白胎色） */
  baseColor?: [number, number, number];
}

/** 每个图表像素的标记 */
export const MASK_PAINT = 0; // 有效映射，已上画稿颜色
export const MASK_TIR = 1; // 正面视线全反射，看不到内壁画，禁画区
export const MASK_UNMAPPED = 2; // 正面取景未覆盖（背面/轮廓外）

export interface ReverseStats {
  totalMs: number;
  gridMs: number;
  warpMs: number;
  chartWidth: number;
  chartHeight: number;
  mappedTexels: number;
  tirTexels: number;
  unmappedTexels: number;
  tirFraction: number;
  mappedFraction: number;
  /** 中心区→边缘的局部缩放比，>1 表示边缘被压缩 */
  compressionRatio: number;
  /** 网格上统计到的边缘最小 d(q)/d(p) 与中心比值 */
  edgeScale: number;
  centerScale: number;
  /** worker 内附带的往返校验结果 */
  roundtrip?: RoundTripMetric;
  /** 往返校验耗时 ms（不计入反推 totalMs） */
  verifyMs?: number;
}

export interface RoundTripMetric {
  width: number;
  height: number;
  comparedPixels: number;
  meanAbsDiff: number; // 0..255 平均每通道绝对差
  maxAbsDiff: number;
  meanPixelDiff: number; // 每像素 RGB 平均差（“平均不超过一个像素”口径）
}

export interface ReverseResult {
  chartWidth: number;
  chartHeight: number;
  /** RGBA 内壁反画稿（图表坐标，第 0 行=瓶口） */
  chart: Uint8ClampedArray;
  /** 每像素 mask 标记 */
  mask: Uint8Array;
  stats: ReverseStats;
}
