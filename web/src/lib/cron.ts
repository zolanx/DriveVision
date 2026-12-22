export type CronMode = "minutes" | "hourly" | "daily" | "weekly" | "monthly" | "custom";

export interface CronDraft {
  mode: CronMode;
  minutes: number;
  minute: number;
  hour: number;
  weekday: number;
  day: number;
  custom: string;
}

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
};

const WEEKDAY_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
};

const FIELD_SPECS = [
  { label: "分钟", min: 0, max: 59, names: undefined },
  { label: "小时", min: 0, max: 23, names: undefined },
  { label: "日期", min: 1, max: 31, names: undefined },
  { label: "月份", min: 1, max: 12, names: MONTH_NAMES },
  { label: "星期", min: 0, max: 6, names: WEEKDAY_NAMES }
] as const;

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function parseFieldValue(token: string, names?: Record<string, number>) {
  const named = names?.[token.toLowerCase()];
  if (named !== undefined) return named;
  if (!/^\d+$/.test(token)) return null;
  return Number(token);
}

function validateField(field: string, index: number): string | null {
  const spec = FIELD_SPECS[index];
  if (field === "") return `${spec.label}字段不能为空。`;
  for (const item of field.split(",")) {
    if (item === "") return `${spec.label}字段格式不正确。`;
    const parts = item.split("/");
    if (parts.length > 2) return `${spec.label}字段格式不正确。`;
    const base = parts[0];
    const stepText = parts[1];
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
        return `${spec.label}字段的步长必须是正整数。`;
      }
    }
    if (base === "*" || base === "?") continue;
    const bounds = base.split("-");
    if (bounds.length > 2) return `${spec.label}字段范围格式不正确。`;
    const start = parseFieldValue(bounds[0], spec.names);
    if (start === null) return `${spec.label}字段包含无法识别的值 ${bounds[0]}。`;
    const end = bounds.length === 2 ? parseFieldValue(bounds[1], spec.names) : stepText !== undefined ? spec.max : start;
    if (end === null) return `${spec.label}字段包含无法识别的值 ${bounds[1]}。`;
    if (start < spec.min || end > spec.max) {
      return `${spec.label}字段范围必须在 ${spec.min}–${spec.max} 之间。`;
    }
    if (start > end) return `${spec.label}字段的起始值不能大于结束值。`;
  }
  return null;
}

export function validateCron(expr: string): string | null {
  const trimmed = expr.trim();
  if (trimmed === "") return "请填写 cron 表达式。";
  if (trimmed.startsWith("@") || trimmed.includes("TZ=") || trimmed.includes("CRON_TZ=")) {
    return "只支持 5 位 cron 表达式。";
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return `需要 5 个字段，当前是 ${fields.length} 个。`;
  for (let index = 0; index < fields.length; index += 1) {
    const error = validateField(fields[index], index);
    if (error) return error;
  }
  return null;
}

function weekdayFromToken(token: string) {
  const value = parseFieldValue(token, WEEKDAY_NAMES);
  if (value === null || value < 0 || value > 6) return null;
  return value;
}

export function describeCron(expr: string) {
  const trimmed = expr.trim();
  if (validateCron(trimmed)) return "表达式不合法";
  const [minute, hour, day, month, weekday] = trimmed.split(/\s+/);
  if (month !== "*") return "自定义周期";
  if (hour === "*" && day === "*" && weekday === "*") {
    const step = /^\*\/(\d+)$/.exec(minute);
    if (step) return `每隔 ${Number(step[1])} 分钟`;
    if (/^\d+$/.test(minute)) return `每小时第 ${Number(minute)} 分钟`;
    return "自定义周期";
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return "自定义周期";
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (day === "*" && weekday === "*") return `每天 ${time}`;
  if (day === "*") {
    const value = weekdayFromToken(weekday);
    if (value !== null) return `每${WEEKDAY_LABELS[value]} ${time}`;
  }
  if (weekday === "*" && /^\d+$/.test(day)) return `每月 ${Number(day)} 日 ${time}`;
  return "自定义周期";
}

export function draftFromCron(expr: string): CronDraft {
  const trimmed = expr.trim();
  const day = trimmed.split(/\s+/);
  const defaults: CronDraft = {
    mode: "daily",
    minutes: 15,
    minute: 0,
    hour: 0,
    weekday: 1,
    day: 1,
    custom: trimmed
  };
  if (validateCron(trimmed)) return { ...defaults, mode: "custom" };
  const [minute, hour, dayOfMonth, month, weekday] = day;
  if (month !== "*") return { ...defaults, mode: "custom" };
  const step = /^\*\/(\d+)$/.exec(minute);
  if (step && hour === "*" && dayOfMonth === "*" && weekday === "*") {
    return { ...defaults, mode: "minutes", minutes: Number(step[1]) };
  }
  if (!/^\d+$/.test(minute)) return { ...defaults, mode: "custom" };
  const minuteValue = Number(minute);
  if (hour === "*" && dayOfMonth === "*" && weekday === "*") {
    return { ...defaults, mode: "hourly", minute: minuteValue };
  }
  if (!/^\d+$/.test(hour)) return { ...defaults, mode: "custom" };
  const hourValue = Number(hour);
  if (dayOfMonth === "*" && weekday === "*") {
    return { ...defaults, mode: "daily", minute: minuteValue, hour: hourValue };
  }
  if (dayOfMonth === "*" && /^\d+$/.test(weekday) && Number(weekday) <= 6) {
    return {
      ...defaults,
      mode: "weekly",
      minute: minuteValue,
      hour: hourValue,
      weekday: Number(weekday)
    };
  }
  if (weekday === "*" && /^\d+$/.test(dayOfMonth)) {
    return {
      ...defaults,
      mode: "monthly",
      minute: minuteValue,
      hour: hourValue,
      day: Number(dayOfMonth)
    };
  }
  return { ...defaults, mode: "custom" };
}

export function cronFromDraft(draft: CronDraft) {
  switch (draft.mode) {
    case "minutes":
      return `*/${draft.minutes} * * * *`;
    case "hourly":
      return `${draft.minute} * * * *`;
    case "daily":
      return `${draft.minute} ${draft.hour} * * *`;
    case "weekly":
      return `${draft.minute} ${draft.hour} * * ${draft.weekday}`;
    case "monthly":
      return `${draft.minute} ${draft.hour} ${draft.day} * *`;
    default:
      return draft.custom.trim();
  }
}
