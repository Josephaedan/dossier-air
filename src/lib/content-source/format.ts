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

export type ParsedPortfolio = {
  experience: ParsedExperience[];
  projects: ParsedProject[];
  education: ParsedEducation[];
  achievements: ParsedAchievement[];
  technologies: ParsedTechnology[];
  warnings: string[];
  skippedPaths: string[];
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

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) return unquote(trimmed);
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseInlineArray(raw: string): unknown[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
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
  items.push(current);
  return items.map((item) => parseScalar(item));
}

/** Parses markdown with optional `---` YAML frontmatter into `{ data, body }`. */
export function parseFrontmatter(input: string): { data: Record<string, unknown>; body: string } {
  const normalized = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---\n")) return { data: {}, body: normalized.trim() };

  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return { data: {}, body: normalized.trim() };

  const afterFence = endIndex + 4;
  if (afterFence < normalized.length && normalized[afterFence] !== "\n") {
    return { data: {}, body: normalized.trim() };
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
      (data[activeArrayKey] as unknown[]).push(parseScalar(value));
      continue;
    }

    activeArrayKey = null;
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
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
    } else if (value.startsWith("[") && value.endsWith("]")) {
      data[key] = parseInlineArray(value);
    } else {
      data[key] = parseScalar(value);
    }
  }

  return { data, body };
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
  };

  for (const file of files) {
    const kind = contentKindForPath(file.path, options.contentPath);
    if (!kind) continue;

    if (kind === "technologies") {
      let json: unknown;
      try {
        json = JSON.parse(file.content);
      } catch {
        result.warnings.push(`Skipped ${file.path}: invalid JSON.`);
        result.skippedPaths.push(file.path);
        continue;
      }
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        result.warnings.push(`Skipped ${file.path}: expected a JSON object.`);
        result.skippedPaths.push(file.path);
        continue;
      }
      const data = json as Record<string, unknown>;
      const name = str(data.name);
      if (!name) {
        result.warnings.push(`Skipped ${file.path}: missing technology name.`);
        result.skippedPaths.push(file.path);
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

    const { data, body } = parseFrontmatter(file.content);
    const dates = readDates(data);
    const sort = num(data.order ?? data.sort);

    if (kind === "experience") {
      const extra = extraKeys(data, EXPERIENCE_KEYS);
      result.experience.push({
        path: file.path,
        sha: file.sha,
        role: str(data.role ?? data.title),
        company: str(data.company),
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
      const extra = extraKeys(data, PROJECT_KEYS);
      result.projects.push({
        path: file.path,
        sha: file.sha,
        name: str(data.name ?? data.title),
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
      const extra = extraKeys(data, EDUCATION_KEYS);
      result.education.push({
        path: file.path,
        sha: file.sha,
        degree: str(data.degree ?? data.title),
        school: str(data.school ?? data.institution),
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
      const extra = extraKeys(data, ACHIEVEMENT_KEYS);
      result.achievements.push({
        path: file.path,
        sha: file.sha,
        title: str(data.title ?? data.name),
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
