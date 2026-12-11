export interface ParsedCronExpression {
  expression: string;
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
}

interface CronField {
  any: boolean;
  values: ReadonlySet<number>;
}

export interface CronDateParts {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
}

const CRON_CACHE = new Map<string, ParsedCronExpression>();
const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export function isValidCronExpression(expression: string): boolean {
  try {
    parseCronExpression(expression);
    return true;
  } catch {
    return false;
  }
}

export function parseCronExpression(expression: string): ParsedCronExpression {
  const normalized = expression.trim().replace(/\s+/g, " ");
  const cached = CRON_CACHE.get(normalized);
  if (cached) {
    return cached;
  }
  const parts = normalized.split(" ");
  if (parts.length !== 5) {
    throw new Error("执行周期必须是 5 位 cron 表达式。");
  }

  const parsed: ParsedCronExpression = {
    expression: normalized,
    minute: parseCronField(parts[0]!, 0, 59, "分钟"),
    hour: parseCronField(parts[1]!, 0, 23, "小时"),
    dayOfMonth: parseCronField(parts[2]!, 1, 31, "日期"),
    month: parseCronField(parts[3]!, 1, 12, "月份"),
    dayOfWeek: parseCronField(parts[4]!, 0, 7, "星期", true)
  };
  if (CRON_CACHE.size > 200) {
    CRON_CACHE.clear();
  }
  CRON_CACHE.set(normalized, parsed);
  return parsed;
}

export function cronMatchesDate(
  expression: string | ParsedCronExpression,
  date: Date,
  timeZone = "Asia/Shanghai"
): boolean {
  const parsed =
    typeof expression === "string" ? parseCronExpression(expression) : expression;
  const parts = getCronDateParts(date, timeZone);
  if (
    !parsed.minute.values.has(parts.minute) ||
    !parsed.hour.values.has(parts.hour) ||
    !parsed.month.values.has(parts.month)
  ) {
    return false;
  }

  const dayOfMonthMatches = parsed.dayOfMonth.values.has(parts.dayOfMonth);
  const dayOfWeekMatches = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  if (parsed.dayOfMonth.any && parsed.dayOfWeek.any) {
    return true;
  }
  if (parsed.dayOfMonth.any) {
    return dayOfWeekMatches;
  }
  if (parsed.dayOfWeek.any) {
    return dayOfMonthMatches;
  }
  return dayOfMonthMatches || dayOfWeekMatches;
}

export function getCronDateParts(
  date: Date,
  timeZone = "Asia/Shanghai"
): CronDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short"
  });
  const values = new Map(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  const weekday = WEEKDAY_INDEX[values.get("weekday") ?? ""];
  if (weekday === undefined) {
    throw new Error("无法解析当前星期。");
  }
  return {
    minute: Number(values.get("minute")),
    hour: Number(values.get("hour")),
    dayOfMonth: Number(values.get("day")),
    month: Number(values.get("month")),
    dayOfWeek: weekday
  };
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  label: string,
  normalizeSunday = false
): CronField {
  if (!raw) {
    throw new Error(`${label}字段不能为空。`);
  }
  const values = new Set<number>();
  for (const token of raw.split(",")) {
    if (!token) {
      throw new Error(`${label}字段包含空值。`);
    }
    const [rangeText, stepText, extra] = token.split("/");
    if (!rangeText || extra !== undefined) {
      throw new Error(`${label}字段格式不合法。`);
    }
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`${label}字段步长必须是正整数。`);
    }

    let start: number;
    let end: number;
    if (rangeText === "*") {
      start = min;
      end = max;
    } else if (rangeText.includes("-")) {
      const [startText, endText, rangeExtra] = rangeText.split("-");
      if (!startText || !endText || rangeExtra !== undefined) {
        throw new Error(`${label}字段范围不合法。`);
      }
      start = Number(startText);
      end = Number(endText);
    } else {
      start = Number(rangeText);
      end = start;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(`${label}字段超出允许范围。`);
    }
    for (let value = start; value <= end; value += step) {
      values.add(normalizeSunday && value === 7 ? 0 : value);
    }
  }

  const expectedSize = normalizeSunday
    ? max - min
    : max - min + 1;
  return {
    any: values.size >= expectedSize,
    values
  };
}
