import type { TaskConf } from "./points.ts";

export interface Plan {
  maxUploadBytes: number;
  maxSide: number | null;
  interpolation: boolean;
  batch: boolean;
  priority: boolean;
}

export const FREE: Plan = {
  maxUploadBytes: 10 * 1000 * 1000,
  maxSide: 3000,
  interpolation: false,
  batch: false,
  priority: false,
};

export const PAID: Plan = {
  maxUploadBytes: 100 * 1000 * 1000,
  maxSide: null,
  interpolation: true,
  batch: true,
  priority: true,
};

export const FREE_MONTHLY_POINTS = 30;
export const RESULT_TTL_DAYS = 7;
export const HISTORY_DAYS = 3;

export type LimitError = "oversize" | "resolution" | "interpolation_locked" | "batch_locked";

export function checkLimits(
  plan: Plan,
  file: { bytes: number; width?: number; height?: number },
  conf: TaskConf,
): LimitError | null {
  if (file.bytes > plan.maxUploadBytes) return "oversize";
  if (plan.maxSide !== null && Math.max(file.width ?? 0, file.height ?? 0) > plan.maxSide) {
    return "resolution";
  }
  if (!plan.interpolation && conf.inter > 1) return "interpolation_locked";
  if (!plan.batch && conf.type === "zip") return "batch_locked";
  return null;
}
