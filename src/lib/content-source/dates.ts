// Free-text date parsing and format-preserving write-back for Portfolio content (#22).

export type ParsedDate = {
  year: number | null;
  /** 1–12, or null when only the year is known. */
  month: number | null;
  current: boolean;
};

const CURRENT_MARKERS = new Set(["present", "current", "now", "ongoing", "today"]);

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const SEASONS: Readonly<Record<string, number>> = {
  spring: 3,
  summer: 6,
  fall: 9,
  autumn: 9,
  winter: 12,
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const FULL_MONTH_NAMES = new Set<string>(FULL_MONTHS.map((month) => month.toLowerCase()));

const isValidMonth = (month: number) => month >= 1 && month <= 12;
const isValidYear = (year: number) => year >= 1900 && year <= 2200;

/**
 * Parses free-text portfolio dates like "Jan 2022", "2022-01", "Summer 2021",
 * "2020", or "Present" into structured fields. Unparseable text returns nulls
 * so the caller can still preserve the raw string for writing back.
 */
export function parseDateText(input: string): ParsedDate {
  const trimmed = input.trim();
  if (!trimmed) return { year: null, month: null, current: false };
  const lower = trimmed.toLowerCase();
  if (CURRENT_MARKERS.has(lower)) return { year: null, month: null, current: true };

  // "2022"
  const yearOnly = /^(\d{4})$/.exec(trimmed);
  if (yearOnly) {
    const year = Number(yearOnly[1]);
    if (isValidYear(year)) return { year, month: null, current: false };
  }

  // "2022-01", "2022/9", "2022-04-15"
  const iso = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    if (isValidYear(year) && isValidMonth(month)) return { year, month, current: false };
    return { year: null, month: null, current: false };
  }

  // "03/2021", "12-2020"
  const monthYearNum = /^(\d{1,2})[-/](\d{4})$/.exec(trimmed);
  if (monthYearNum) {
    const month = Number(monthYearNum[1]);
    const year = Number(monthYearNum[2]);
    if (isValidYear(year) && isValidMonth(month)) return { year, month, current: false };
    return { year: null, month: null, current: false };
  }

  // "Jan 2022", "January 2022", "Sept. 2021", "March, 2020", "Summer 2021"
  const wordFirst = /^([a-z]+)\.?,?\s+(\d{4})$/i.exec(trimmed);
  if (wordFirst) {
    const word = wordFirst[1].toLowerCase();
    const year = Number(wordFirst[2]);
    const month = MONTHS[word] ?? SEASONS[word];
    if (month && isValidYear(year)) return { year, month, current: false };
  }

  // "2023 Nov", "2023 November"
  const yearFirst = /^(\d{4})\s+([a-z]+)\.?$/i.exec(trimmed);
  if (yearFirst) {
    const year = Number(yearFirst[1]);
    const word = yearFirst[2].toLowerCase();
    const month = MONTHS[word] ?? SEASONS[word];
    if (month && isValidYear(year)) return { year, month, current: false };
  }

  return { year: null, month: null, current: false };
}

/**
 * Formats a structured date back for writing to Portfolio content.
 * Keeps `raw` verbatim when the structured values still match what `raw`
 * parsed to (or when `raw` was unparseable free text). If the date was
 * edited, formats the new date in `raw`'s original style where recognized.
 */
export function formatDateForWriteBack(
  year: number | null,
  month: number | null,
  current: boolean,
  raw?: string,
): string {
  const trimmedRaw = raw?.trim();
  if (trimmedRaw) {
    const parsedRaw = parseDateText(trimmedRaw);
    if (parsedRaw.year === year && parsedRaw.month === month && parsedRaw.current === current) {
      return trimmedRaw;
    }
  }

  if (current) return trimmedRaw && CURRENT_MARKERS.has(trimmedRaw.toLowerCase()) ? trimmedRaw : "Present";
  if (year === null) return "";

  if (trimmedRaw) {
    if (/^\d{4}$/.test(trimmedRaw)) return String(year);
    const isoMatch = /^(\d{4})([-/.])(\d{1,2})([-/.]\d{1,2})?$/.exec(trimmedRaw);
    if (isoMatch && month !== null) {
      const [, , sep, monthRaw, dayPart] = isoMatch;
      const mm = monthRaw.length === 2 ? String(month).padStart(2, "0") : String(month);
      if (dayPart) return `${year}${sep}${mm}${dayPart[0]}01`;
      return `${year}${sep}${mm}`;
    }
    const monthFirstNum = /^(\d{1,2})([-/.])(\d{4})$/.exec(trimmedRaw);
    if (monthFirstNum && month !== null) {
      const [, monthRaw, sep] = monthFirstNum;
      const mm = monthRaw.length === 2 ? String(month).padStart(2, "0") : String(month);
      return `${mm}${sep}${year}`;
    }
    const wordMatch = /^([a-z]+)\.?,?\s+\d{4}$/i.exec(trimmedRaw);
    if (wordMatch && month !== null) {
      const word = wordMatch[1].toLowerCase();
      if (FULL_MONTH_NAMES.has(word)) return `${FULL_MONTHS[month - 1]} ${year}`;
      if (word in MONTHS) return `${SHORT_MONTHS[month - 1]} ${year}`;
    }
    const yearFirstMatch = /^\d{4}\s+([a-z]+)\.?$/i.exec(trimmedRaw);
    if (yearFirstMatch && month !== null) {
      const word = yearFirstMatch[1].toLowerCase();
      if (FULL_MONTH_NAMES.has(word)) return `${year} ${FULL_MONTHS[month - 1]}`;
      if (word in MONTHS) return `${year} ${SHORT_MONTHS[month - 1]}`;
    }
  }

  if (month === null) return String(year);
  return `${SHORT_MONTHS[month - 1]} ${year}`;
}
