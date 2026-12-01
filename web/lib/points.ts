// GPU point pricing. Mirrors bigmp4's client-side calc_point exactly:
// ceil(frame_num * 0.1 * scale_rate * inter_rate * (color ? 1.3 : 1))

export type Style = "photo" | "art";
export type Noise = -1 | 0 | 1 | 2 | 3;
export type Scale = 1 | 2 | 4;
export type Inter = 1 | 2 | 4;
export type TaskType = "video" | "gif" | "zip";

export interface TaskConf {
  type: TaskType;
  style: Style;
  noise: Noise;
  scale: Scale;
  inter: Inter;
  color: boolean;
  slow: boolean;
  frameNum: number;
}

export const RATE_MAP = {
  scale: { 1: 1, 2: 1.3, 4: 2.6 },
  inter: { 1: 1, 2: 1.3, 4: 1.8 },
  color: 1.3,
} as const;

export const POINT_PER_FRAME = 0.1;
export const USD_PER_POINT = 0.02;
export const MIN_PURCHASE = 300;
// Purchase bonus multiplier, keyed by minimum quantity.
export const NUM_BONUS: Record<number, number> = { 600: 1.1, 900: 1.2, 1200: 1.3, 3000: 1.4 };

// Interpolation and slow motion only make sense for multi-frame inputs.
export function normalizeConf(conf: TaskConf): TaskConf {
  const animated = (conf.type === "video" || conf.type === "gif") && conf.frameNum > 1;
  const inter: Inter = animated ? conf.inter : 1;
  return { ...conf, inter, slow: animated && inter > 1 && conf.slow };
}

export function calcPoint(conf: TaskConf): number {
  const c = normalizeConf(conf);
  // Round to 1e-9 first so float noise (e.g. 14.500000000000002) doesn't bump the ceil.
  const raw = c.frameNum * POINT_PER_FRAME * RATE_MAP.scale[c.scale] * RATE_MAP.inter[c.inter] *
    (c.color ? RATE_MAP.color : 1);
  return Math.ceil(Math.round(raw * 1e9) / 1e9);
}

export function purchaseQuote(num: number): { points: number; usd: number } {
  const tiers = Object.keys(NUM_BONUS).map(Number).sort((a, b) => b - a);
  const tier = tiers.find((t) => num >= t);
  const bonus = tier === undefined ? 1 : NUM_BONUS[tier];
  return { points: Math.ceil(bonus * num), usd: Math.round(num * USD_PER_POINT * 100) / 100 };
}
