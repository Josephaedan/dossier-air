import { z } from "zod";

// The Embed's appearance (#21): how the widget on the Owner's own site looks.
// Kept as one setting (`embedAppearance`) and served inside /api/public/embed.js
// as data. Nothing here is ever concatenated into CSS: colours are hex only, a
// font is an id from the allow-list below and the radius a small whole number.

/** "Match my site" reads the host page's styles; "Custom" uses the Owner's choices. */
export const EMBED_MODES = ["match", "custom"] as const;
export type EmbedMode = (typeof EMBED_MODES)[number];

/**
 * The fonts a Custom appearance may use: a short list of web-safe stacks and
 * "Inherit from my site". The stacks are constants here, so a stored value can
 * only ever pick one by id; it can't bring its own.
 */
export const EMBED_FONTS = {
  inherit: { label: "Inherit from my site", stack: null },
  system: { label: "System sans-serif", stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
  serif: { label: "Serif", stack: 'Georgia, "Times New Roman", Times, serif' },
  mono: { label: "Monospace", stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Courier New", monospace' },
} as const satisfies Record<string, { label: string; stack: string | null }>;
export type EmbedFontId = keyof typeof EMBED_FONTS;
const FONT_IDS = Object.keys(EMBED_FONTS) as [EmbedFontId, ...EmbedFontId[]];

export const EMBED_RADIUS = { min: 0, max: 24 } as const;

/** `#abc` or `#aabbcc`, nothing else: no named colours, functions, variables or trailing text. */
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const hexColor = z
  .string()
  .regex(HEX)
  .transform((value) => {
    const digits = value.slice(1).toLowerCase();
    return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits}`;
  });

/** A radius from a number or from the text of one, e.g. an input's value. */
const radius = z.preprocess((value) => (typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : value), z.number().int().min(EMBED_RADIUS.min).max(EMBED_RADIUS.max));

/** What the Embed page saves: strict, so a bad value is refused with a message. */
export const embedAppearanceSchema = z.object({
  mode: z.enum(EMBED_MODES),
  accent: hexColor,
  background: hexColor,
  text: hexColor,
  font: z.enum(FONT_IDS),
  radius,
});
export type EmbedAppearance = z.output<typeof embedAppearanceSchema>;

/** The widget's own look, which Custom starts from. */
export const DEFAULT_EMBED_APPEARANCE: EmbedAppearance = {
  mode: "match",
  accent: "#1f4e5f",
  background: "#ffffff",
  text: "#1a1a18",
  font: "inherit",
  radius: 10,
};

/** What's stored: every field falls back to its default, so a damaged value never breaks the script. */
export const storedEmbedAppearanceSchema = z.object({
  mode: embedAppearanceSchema.shape.mode.catch(DEFAULT_EMBED_APPEARANCE.mode),
  accent: embedAppearanceSchema.shape.accent.catch(DEFAULT_EMBED_APPEARANCE.accent),
  background: embedAppearanceSchema.shape.background.catch(DEFAULT_EMBED_APPEARANCE.background),
  text: embedAppearanceSchema.shape.text.catch(DEFAULT_EMBED_APPEARANCE.text),
  font: embedAppearanceSchema.shape.font.catch(DEFAULT_EMBED_APPEARANCE.font),
  radius: embedAppearanceSchema.shape.radius.catch(DEFAULT_EMBED_APPEARANCE.radius),
});

/** Reads any value as an appearance: a field that isn't valid is its default, and not an object is all defaults. */
export function parseEmbedAppearance(value: unknown): EmbedAppearance {
  const parsed = storedEmbedAppearanceSchema.safeParse(value !== null && typeof value === "object" ? value : {});
  return parsed.success ? parsed.data : DEFAULT_EMBED_APPEARANCE;
}

/** Colours the Custom form starts from. Only the colours: choosing one leaves the font and radius alone. */
export const EMBED_PRESETS: readonly { id: "light" | "dark"; label: string; colors: Pick<EmbedAppearance, "accent" | "background" | "text"> }[] = [
  { id: "light", label: "Light", colors: { accent: "#1f4e5f", background: "#ffffff", text: "#1a1a18" } },
  { id: "dark", label: "Dark", colors: { accent: "#38bdf8", background: "#111318", text: "#f3f4f6" } },
];

/** What the embed script is given: data only, already checked. */
export type ScriptAppearance =
  | { mode: "match" }
  | { mode: "custom"; accent: string; background: string; text: string; fontStack: string | null; radius: number };

/** The appearance as the script gets it, checked again here whoever built it. */
export function scriptAppearance(appearance: unknown): ScriptAppearance {
  const checked = parseEmbedAppearance(appearance);
  if (checked.mode === "match") return { mode: "match" };
  const { accent, background, text, radius } = checked;
  return { mode: "custom", accent, background, text, fontStack: EMBED_FONTS[checked.font].stack, radius };
}
