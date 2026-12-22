import type { ContentFile } from "./adapter";
import { formatDateForWriteBack, parseDateText } from "./dates";

// Documented Portfolio content format parser and serializer (#22).
// - Markdown files with YAML frontmatter: experience/, projects/, education/, achievements/
// - JSON files: technologies/
// Zero external YAML dependency: supports the exact subset documented in
// docs/portfolio-content-format.md while preserving unknown keys for round trips.

export type ContentKind = "experience" | "projects" | "education" | "achievements" | "technologies";

export type EntryMeta = {
  rawStart?: string;
  rawEnd?: string;
  rawDate?: string;
  /** Original technology reference order so round-trip exports avoid noisy diffs. */
  techOrder?: string[];
  extra?: Record<string, unknown>;
};

export type TechMeta = {
  slug?: string;
  subtitle?: string;
  link?: string;
  /** True when the file adopted a pre-existing Dossier skill rather than creating one. */
  adopted?: boolean;
  extra?: Record<string, unknown>;
};

export type ParsedExperience = {
  path: string;
  sha?: string;
  role: string;
  company: string;
  location: string;
  descriptor: string;
  volunteering: boolean;
  startYear: number | null;
  startMonth: number | null;
  endYear: number | null;
  endMonth: number | null;
  current: boolean;
  bullets: string;
  technologies: string[];
  sort: number | null;
  meta: EntryMeta;
};

export type ParsedProject = {
  path: string;
  sha?: string;
  name: string;
  link: string;
  startYear: number | null;
  startMonth: number | null;
  endYear: number | null;
  endMonth: number | null;
  current: boolean;
  bullets: string;
  technologies: string[];
  sort: number | null;
  meta: EntryMeta;
};

export type ParsedEducation = {
  path: string;
  sha?: string;
  degree: string;
  school: string;
  startYear: number | null;
  startMonth: number | null;
  endYear: number | null;
  endMonth: number | null;
  current: boolean;
  notes: string;
  sort: number | null;
  meta: EntryMeta;
};

export type ParsedAchievement = {
  path: string;
  sha?: string;
  title: string;
  subtitle: string;
  startYear: number | null;
  startMonth: number | null;
  endYear: number | null;
  endMonth: number | null;
  current: boolean;
  details: string;
  link: string;
  sort: number | null;
  meta: EntryMeta;
};

export type ParsedTechnology = {
  path: string;
  sha?: string;
  slug: string;
  name: string;
  subtitle: string;
  link: string;
  group: string;
  sort: number | null;
  meta: TechMeta;
};

export type SkippedFile = {
  path: string;
  reason: string;
};

export type ParsedPortfolio = {
  experience: ParsedExperience[];
  projects: ParsedProject[];
  education: ParsedEducation[];
  achievements: ParsedAchievement[];
  technologies: ParsedTechnology[];
  warnings: string[];
  skippedPaths: string[];
  skippedFiles: SkippedFile[];
};

// ─── Path matching ───────────────────────────────────────────────────────────

const MD_KINDS: readonly Exclude<ContentKind, "technologies">[] = ["experience", "projects", "education", "achievements"];

/**
 * Classifies a repository-relative path into its Portfolio content kind, or null if unsupported.
 * Enforces strict `<content-path>/<kind>/<file>` depth (no nested subfolders) and matches
 * `.md` / `.json` extensions case-insensitively.
 */
export function contentKindForPath(filePath: string, contentPath?: string): ContentKind | null {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  let relative = normalized;
  if (contentPath !== undefined) {
    const base = contentPath
      .replace(/\\/g, "/")
      .trim()
      .replace(/^\/+|\/+$/g, "");
    if (base) {
      if (!normalized.startsWith(`${base}/`)) return null;
      relative = normalized.slice(base.length + 1);
    }
  }
  const parts = relative.split("/");
  if (contentPath !== undefined) {
    if (parts.length !== 2) return null;
  } else if (parts.length < 2 || parts.length > 3) {
    return null;
  }
  const folder = parts[parts.length - 2];
  const file = parts[parts.length - 1];
  if (!file) return null;
  if (folder === "technologies" && /\.json$/i.test(file)) return "technologies";
  if ((MD_KINDS as readonly string[]).includes(folder) && /\.md$/i.test(file)) {
    return folder as Exclude<ContentKind, "technologies">;
  }
  return null;
}

const slugFromPath = (filePath: string) => {
  const base = filePath.replace(/\\/g, "/").split("/").pop() ?? filePath;
  return base.replace(/\.(md|json)$/i, "");
};

// ─── YAML frontmatter subset ─────────────────────────────────────────────────

function parseScalarStrict(raw: string, label: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return { ok: true, value: null };
  if (trimmed === "true") return { ok: true, value: true };
  if (trimmed === "false") return { ok: true, value: false };
  if (trimmed.startsWith('"')) {
    if (trimmed.length < 2 || !trimmed.endsWith('"')) {
      return { ok: false, error: `unterminated quote in "${label}"` };
    }
    try {
      return { ok: true, value: JSON.parse(trimmed) as string };
    } catch {
      return { ok: false, error: `invalid quoted string in "${label}"` };
    }
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length < 2 || !trimmed.endsWith("'")) {
      return { ok: false, error: `unterminated quote in "${label}"` };
    }
    return { ok: true, value: trimmed.slice(1, -1).replace(/''/g, "'") };
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return { ok: true, value: Number(trimmed) };
  return { ok: true, value: trimmed };
}

function parseInlineArrayStrict(raw: string, label: string): { ok: true; value: unknown[] } | { ok: false; error: string } {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return { ok: true, value: [] };
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  let escaped = false;
  for (const ch of inner) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote === '"') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = quote === ch ? null : quote === null ? ch : quote;
      current += ch;
      continue;
    }
    if (ch === "," && quote === null) {
      items.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    return { ok: false, error: `unterminated quote in "${label}"` };
  }
  items.push(current);
  const parsed: unknown[] = [];
  for (const item of items) {
    const scalar = parseScalarStrict(item, label);
    if (!scalar.ok) return scalar;
    parsed.push(scalar.value);
  }
  return { ok: true, value: parsed };
}

function parseFrontmatterStrict(
  input: string,
): { ok: true; data: Record<string, unknown>; body: string } | { ok: false; error: string } {
  const normalized = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { ok: false, error: "missing YAML frontmatter" };
  }

  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) {
    return { ok: false, error: "missing closing frontmatter delimiter (---)" };
  }

  const afterFence = endIndex + 4;
  if (afterFence < normalized.length && normalized[afterFence] !== "\n") {
    return { ok: false, error: "missing closing frontmatter delimiter (---)" };
  }

  const header = normalized.slice(4, endIndex);
  const body = normalized.slice(afterFence).trim();
  const data: Record<string, unknown> = {};
  const lines = header.split("\n");

  let activeArrayKey: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (activeArrayKey && /^\s*-\s+/.test(line)) {
      const value = line.replace(/^\s*-\s+/, "");
      const scalar = parseScalarStrict(value, activeArrayKey);
      if (!scalar.ok) return scalar;
      (data[activeArrayKey] as unknown[]).push(scalar.value);
      continue;
    }

    activeArrayKey = null;
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      return { ok: false, error: `invalid frontmatter line "${trimmed}"` };
    }
    const [, key, rawValue] = match;
    const value = rawValue.trim();

    if (value === "") {
      let nextNonEmpty = "";
      for (let j = i + 1; j < lines.length; j += 1) {
        const nextTrimmed = lines[j].trim();
        if (!nextTrimmed || nextTrimmed.startsWith("#")) continue;
        nextNonEmpty = lines[j];
        break;
      }
      if (/^\s*-\s+/.test(nextNonEmpty)) {
        data[key] = [];
        activeArrayKey = key;
      } else {
        data[key] = "";
      }
    } else if (value.startsWith("[")) {
      if (!value.endsWith("]")) {
        return { ok: false, error: `unclosed array in "${key}"` };
      }
      const array = parseInlineArrayStrict(value, key);
      if (!array.ok) return array;
      data[key] = array.value;
    } else {
      const scalar = parseScalarStrict(value, key);
      if (!scalar.ok) return scalar;
      data[key] = scalar.value;
    }
  }

  return { ok: true, data, body };
}

/** Parses markdown with optional `---` YAML frontmatter into `{ data, body }`. */
export function parseFrontmatter(input: string): { data: Record<string, unknown>; body: string } {
  const parsed = parseFrontmatterStrict(input);
  if (!parsed.ok) {
    return { data: {}, body: input.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim() };
  }
  return { data: parsed.data, body: parsed.body };
}

const NEEDS_QUOTES = /^[\s"'[{&*!|>%@`#?:,-]|[:#]\s|[\s]$|^(true|false|null|~|-?\d+(\.\d+)?)$/i;

function serializeScalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const text = String(value);
  if (text === "") return '""';
  if (NEEDS_QUOTES.test(text) || text.includes("\n") || text.includes('"') || text.includes(":")) {
    return JSON.stringify(text);
  }
  return text;
}

/** Serializes frontmatter keys and markdown body back into a YAML-frontmatter file. */
export function serializeFrontmatter(data: Record<string, unknown>, body: string): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`${key}: [${value.map((item) => serializeScalar(item)).join(", ")}]`);
    } else {
      lines.push(`${key}: ${serializeScalar(value)}`);
    }
  }
  lines.push("---");
  const trimmedBody = body.trim();
  return trimmedBody ? `${lines.join("\n")}\n\n${trimmedBody}\n` : `${lines.join("\n")}\n`;
}

// ─── Bullets ─────────────────────────────────────────────────────────────────

/** Strips leading `- ` / `* ` markers so markdown lists match Dossier's one-per-line bullets. */
export function parseBullets(body: string): string {
  if (!body.trim()) return "";
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*]\s+/, ""))
    .join("\n");
}

/** Formats one-per-line bullets back as a markdown list. */
export function serializeBullets(bullets: string): string {
  const lines = bullets
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  return lines.map((line) => `- ${line.replace(/^[-*]\s+/, "")}`).join("\n");
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim());
const requiredStr = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const bool = (value: unknown): boolean => value === true || value === "true";
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const strArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.map((item) => str(item)).filter(Boolean);
};

function extraKeys(data: Record<string, unknown>, known: ReadonlySet<string>): Record<string, unknown> | undefined {
  const entries = Object.entries(data).filter(([key]) => !known.has(key));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function readDates(data: Record<string, unknown>): {
  startYear: number | null;
  startMonth: number | null;
  endYear: number | null;
  endMonth: number | null;
  current: boolean;
  rawStart?: string;
  rawEnd?: string;
  rawDate?: string;
} {
  const rawStart = str(data.startDate ?? data.start);
  const rawEnd = str(data.endDate ?? data.end);
  const rawDate = str(data.date);
  const start = parseDateText(rawStart || rawDate);
  const end = parseDateText(rawEnd);
  const current = bool(data.current) || end.current || (!rawStart && !rawEnd && start.current);
  return {
    startYear: start.year,
    startMonth: start.month,
    endYear: current ? null : end.year,
    endMonth: current ? null : end.month,
    current,
    ...(rawStart ? { rawStart } : {}),
    ...(rawEnd ? { rawEnd } : {}),
    ...(rawDate ? { rawDate } : {}),
  };
}

const EXPERIENCE_KEYS = new Set(["role", "title", "company", "location", "descriptor", "volunteering", "startDate", "start", "endDate", "end", "current", "technologies"]);
const PROJECT_KEYS = new Set(["name", "title", "link", "url", "startDate", "start", "endDate", "end", "current", "technologies"]);
const EDUCATION_KEYS = new Set(["degree", "title", "school", "institution", "startDate", "start", "endDate", "end", "current"]);
const ACHIEVEMENT_KEYS = new Set(["title", "name", "subtitle", "issuer", "organization", "date", "startDate", "start", "endDate", "end", "current", "link", "url"]);
const TECHNOLOGY_KEYS = new Set(["slug", "name", "subtitle", "link", "url", "group"]);

/** Parses a batch of Portfolio content files into typed collections + non-fatal warnings. */
export function parsePortfolioFiles(files: readonly ContentFile[], options: { contentPath?: string } = {}): ParsedPortfolio {
  const result: ParsedPortfolio = {
    experience: [],
    projects: [],
    education: [],
    achievements: [],
    technologies: [],
    warnings: [],
    skippedPaths: [],
    skippedFiles: [],
  };

  const skip = (filePath: string, reason: string) => {
    result.warnings.push(`Skipped ${filePath}: ${reason}.`);
    result.skippedPaths.push(filePath);
    result.skippedFiles.push({ path: filePath, reason });
  };

  for (const file of files) {
    const kind = contentKindForPath(file.path, options.contentPath);
    if (!kind) continue;

    if (kind === "technologies") {
      let json: unknown;
      try {
        json = JSON.parse(file.content);
      } catch {
        skip(file.path, "invalid JSON");
        continue;
      }
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        skip(file.path, "expected a JSON object");
        continue;
      }
      const data = json as Record<string, unknown>;
      const name = requiredStr(data.name);
      if (!name) {
        skip(file.path, "missing technology name");
        continue;
      }
      const slug = str(data.slug) || slugFromPath(file.path);
      const subtitle = str(data.subtitle);
      const link = str(data.link ?? data.url);
      const group = str(data.group);
      const extra = extraKeys(data, TECHNOLOGY_KEYS);
      result.technologies.push({
        path: file.path,
        sha: file.sha,
        slug,
        name,
        subtitle,
        link,
        group,
        sort: num(data.order ?? data.sort),
        meta: {
          slug,
          ...(subtitle ? { subtitle } : {}),
          ...(link ? { link } : {}),
          ...(extra ? { extra } : {}),
        },
      });
      continue;
    }

    const frontmatter = parseFrontmatterStrict(file.content);
    if (!frontmatter.ok) {
      skip(file.path, frontmatter.error);
      continue;
    }
    const { data, body } = frontmatter;
    const dates = readDates(data);
    const sort = num(data.order ?? data.sort);

    if (kind === "experience") {
      const role = requiredStr(data.role ?? data.title);
      const company = requiredStr(data.company);
      if (!role && !company) {
        skip(file.path, "missing required role or company");
        continue;
      }
      const extra = extraKeys(data, EXPERIENCE_KEYS);
      result.experience.push({
        path: file.path,
        sha: file.sha,
        role,
        company,
        location: str(data.location),
        descriptor: str(data.descriptor),
        volunteering: bool(data.volunteering),
        startYear: dates.startYear,
        startMonth: dates.startMonth,
        endYear: dates.endYear,
        endMonth: dates.endMonth,
        current: dates.current,
        bullets: parseBullets(body),
        technologies: strArray(data.technologies),
        sort,
        meta: {
          ...(dates.rawStart ? { rawStart: dates.rawStart } : {}),
          ...(dates.rawEnd ? { rawEnd: dates.rawEnd } : {}),
          ...(extra ? { extra } : {}),
        },
      });
    } else if (kind === "projects") {
      const name = requiredStr(data.name ?? data.title);
      if (!name) {
        skip(file.path, "missing required project name");
        continue;
      }
      const extra = extraKeys(data, PROJECT_KEYS);
      result.projects.push({
        path: file.path,
        sha: file.sha,
        name,
        link: str(data.link ?? data.url),
        startYear: dates.startYear,
        startMonth: dates.startMonth,
        endYear: dates.endYear,
        endMonth: dates.endMonth,
        current: dates.current,
        bullets: parseBullets(body),
        technologies: strArray(data.technologies),
        sort,
        meta: {
          ...(dates.rawStart ? { rawStart: dates.rawStart } : {}),
          ...(dates.rawEnd ? { rawEnd: dates.rawEnd } : {}),
          ...(extra ? { extra } : {}),
        },
      });
    } else if (kind === "education") {
      const degree = requiredStr(data.degree ?? data.title);
      const school = requiredStr(data.school ?? data.institution);
      if (!degree && !school) {
        skip(file.path, "missing required degree or school");
        continue;
      }
      const extra = extraKeys(data, EDUCATION_KEYS);
      result.education.push({
        path: file.path,
        sha: file.sha,
        degree,
        school,
        startYear: dates.startYear,
        startMonth: dates.startMonth,
        endYear: dates.endYear,
        endMonth: dates.endMonth,
        current: dates.current,
        notes: body.trim(),
        sort,
        meta: {
          ...(dates.rawStart ? { rawStart: dates.rawStart } : {}),
          ...(dates.rawEnd ? { rawEnd: dates.rawEnd } : {}),
          ...(extra ? { extra } : {}),
        },
      });
    } else if (kind === "achievements") {
      const title = requiredStr(data.title ?? data.name);
      if (!title) {
        skip(file.path, "missing required achievement title");
        continue;
      }
      const extra = extraKeys(data, ACHIEVEMENT_KEYS);
      result.achievements.push({
        path: file.path,
        sha: file.sha,
        title,
        subtitle: str(data.subtitle ?? data.issuer ?? data.organization),
        startYear: dates.startYear,
        startMonth: dates.startMonth,
        endYear: dates.endYear,
        endMonth: dates.endMonth,
        current: dates.current,
        details: parseBullets(body),
        link: str(data.link ?? data.url),
        sort,
        meta: {
          ...(dates.rawDate ? { rawDate: dates.rawDate } : {}),
          ...(dates.rawStart ? { rawStart: dates.rawStart } : {}),
          ...(dates.rawEnd ? { rawEnd: dates.rawEnd } : {}),
          ...(extra ? { extra } : {}),
        },
      });
    }
  }

  return result;
}

/** A line of a body as a bullet reads it: trimmed, without its list marker. */
const bulletKey = (line: string) => line.trim().replace(/^[-*]\s+/, "");

/**
 * The body of a file with the lines the bullets changed edited and the rest left as written (prose, blank lines,
 * `*` markers, indentation): a line that's still there keeps its text, one that changed takes the place of the line
 * it replaced (with its marker), a new one is added as a `- ` bullet, a removed one goes.
 */
function mergeBody(originalBody: string, nextBody: string): string {
  const raws = originalBody.split("\n");
  const old: { raw: string; key: string; blanksAfter: number }[] = [];
  for (const raw of raws) {
    if (raw.trim()) old.push({ raw, key: bulletKey(raw), blanksAfter: 0 });
    else if (old.length > 0) old[old.length - 1].blanksAfter += 1;
  }
  const next = nextBody.split("\n").map(bulletKey).filter(Boolean);

  // The longest run of lines both have, in order.
  const common: number[][] = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = next.length - 1; j >= 0; j -= 1) {
      common[i][j] = old[i].key === next[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }

  // Nothing of the old body is left: the new one is written as it comes.
  if (common[0][0] === 0) return nextBody;

  const out: string[] = [];
  const emit = (line: { raw: string; blanksAfter: number }, text: string) => {
    out.push(text);
    for (let blank = 0; blank < line.blanksAfter; blank += 1) out.push("");
  };
  // What's between two lines both have: the old lines there are replaced, in order, by the new ones, and the rest added or dropped.
  const gap = (oldFrom: number, oldTo: number, nextFrom: number, nextTo: number) => {
    const paired = Math.min(oldTo - oldFrom, nextTo - nextFrom);
    for (let k = 0; k < paired; k += 1) emit(old[oldFrom + k], `${/^\s*(?:[-*]\s+)?/.exec(old[oldFrom + k].raw)![0]}${next[nextFrom + k]}`);
    for (let j = nextFrom + paired; j < nextTo; j += 1) out.push(`- ${next[j]}`);
  };
  let i = 0;
  let j = 0;
  let oldFrom = 0;
  let nextFrom = 0;
  while (i < old.length && j < next.length) {
    if (old[i].key === next[j]) {
      gap(oldFrom, i, nextFrom, j);
      emit(old[i], old[i].raw);
      i += 1;
      j += 1;
      oldFrom = i;
      nextFrom = j;
    } else if (common[i + 1][j] >= common[i][j + 1]) i += 1;
    else j += 1;
  }
  gap(oldFrom, old.length, nextFrom, next.length);
  return out.join("\n").trim();
}

/**
 * Gives a serialized file the body of the file it came from, as far as the two say the same, so editing
 * fields or one bullet leaves the rest of the file's own layout alone.
 */
export function keepOriginalBody(serialized: string, original: string | null | undefined, kind: ContentKind): string {
  if (!original || kind === "technologies") return serialized;
  const next = parseFrontmatterStrict(serialized);
  const old = parseFrontmatterStrict(original);
  if (!next.ok || !old.ok || next.body === old.body) return serialized;
  const body = kind === "education" ? (next.body === old.body ? old.body : next.body) : mergeBody(old.body, next.body);
  if (body === next.body) return serialized;
  const end = serialized.indexOf("\n---", 3) + 4;
  return body ? `${serialized.slice(0, end)}\n\n${body}\n` : `${serialized.slice(0, end)}\n`;
}

// ─── Serializers (round-trip write-back) ─────────────────────────────────────

export function serializeExperience(
  item: {
    role: string;
    company: string;
    location: string;
    descriptor: string;
    volunteering: boolean;
    startYear: number | null;
    startMonth: number | null;
    endYear: number | null;
    endMonth: number | null;
    current: boolean;
    bullets: string;
  },
  technologies: readonly string[],
  meta: EntryMeta = {},
): string {
  const startDate = formatDateForWriteBack(item.startYear, item.startMonth, false, meta.rawStart);
  const endDate = item.current
    ? formatDateForWriteBack(null, null, true, meta.rawEnd)
    : formatDateForWriteBack(item.endYear, item.endMonth, false, meta.rawEnd);
  return serializeFrontmatter(
    {
      role: item.role,
      company: item.company,
      location: item.location || undefined,
      descriptor: item.descriptor || undefined,
      volunteering: item.volunteering || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      technologies: technologies.length > 0 ? [...technologies] : undefined,
      ...(meta.extra ?? {}),
    },
    serializeBullets(item.bullets),
  );
}

export function serializeProject(
  item: {
    name: string;
    link: string;
    startYear: number | null;
    startMonth: number | null;
    endYear: number | null;
    endMonth: number | null;
    current: boolean;
    bullets: string;
  },
  technologies: readonly string[],
  meta: EntryMeta = {},
): string {
  const startDate = formatDateForWriteBack(item.startYear, item.startMonth, false, meta.rawStart);
  const endDate = item.current
    ? formatDateForWriteBack(null, null, true, meta.rawEnd)
    : formatDateForWriteBack(item.endYear, item.endMonth, false, meta.rawEnd);
  return serializeFrontmatter(
    {
      name: item.name,
      link: item.link || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      technologies: technologies.length > 0 ? [...technologies] : undefined,
      ...(meta.extra ?? {}),
    },
    serializeBullets(item.bullets),
  );
}

export function serializeEducation(
  item: {
    degree: string;
    school: string;
    startYear: number | null;
    startMonth: number | null;
    endYear: number | null;
    endMonth: number | null;
    current: boolean;
    notes: string;
  },
  meta: EntryMeta = {},
): string {
  const startDate = formatDateForWriteBack(item.startYear, item.startMonth, false, meta.rawStart);
  const endDate = item.current
    ? formatDateForWriteBack(null, null, true, meta.rawEnd)
    : formatDateForWriteBack(item.endYear, item.endMonth, false, meta.rawEnd);
  return serializeFrontmatter(
    {
      degree: item.degree,
      school: item.school,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      ...(meta.extra ?? {}),
    },
    item.notes,
  );
}

export function serializeAchievement(
  item: {
    title: string;
    subtitle: string;
    startYear: number | null;
    startMonth: number | null;
    endYear: number | null;
    endMonth: number | null;
    current: boolean;
    details: string;
    link: string;
  },
  meta: EntryMeta = {},
): string {
  const useSingleDate = Boolean(meta.rawDate) && !meta.rawStart && !meta.rawEnd;
  const date = useSingleDate ? formatDateForWriteBack(item.startYear, item.startMonth, item.current, meta.rawDate) : "";
  const startDate = !useSingleDate ? formatDateForWriteBack(item.startYear, item.startMonth, false, meta.rawStart) : "";
  const endDate = !useSingleDate
    ? item.current
      ? formatDateForWriteBack(null, null, true, meta.rawEnd)
      : formatDateForWriteBack(item.endYear, item.endMonth, false, meta.rawEnd)
    : "";
  return serializeFrontmatter(
    {
      title: item.title,
      subtitle: item.subtitle || undefined,
      date: date || undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      link: item.link || undefined,
      ...(meta.extra ?? {}),
    },
    serializeBullets(item.details),
  );
}

export function serializeTechnology(skill: { name: string; group: string }, meta: TechMeta = {}): string {
  const payload: Record<string, unknown> = {
    name: skill.name,
    ...(meta.subtitle ? { subtitle: meta.subtitle } : {}),
    ...(meta.link ? { link: meta.link } : {}),
    ...(skill.group ? { group: skill.group } : {}),
    ...(meta.extra ?? {}),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}
