import { describe, expect, it } from "vitest";

import {
  DEFAULT_EMBED_APPEARANCE,
  EMBED_FONTS,
  EMBED_PRESETS,
  embedAppearanceSchema,
  parseEmbedAppearance,
  scriptAppearance,
} from "./embed-appearance";

describe("embedAppearanceSchema (#21)", () => {
  it("defaults to Match my site", () => {
    expect(DEFAULT_EMBED_APPEARANCE.mode).toBe("match");
    expect(parseEmbedAppearance(undefined)).toEqual(DEFAULT_EMBED_APPEARANCE);
    expect(parseEmbedAppearance(null)).toEqual(DEFAULT_EMBED_APPEARANCE);
    expect(parseEmbedAppearance("nonsense")).toEqual(DEFAULT_EMBED_APPEARANCE);
  });

  it("accepts hex colours only, normalised to lower-case six digits", () => {
    const parsed = parseEmbedAppearance({ mode: "custom", accent: "#ABC", background: "#112233", text: "#F3F4F6" });
    expect(parsed).toMatchObject({ mode: "custom", accent: "#aabbcc", background: "#112233", text: "#f3f4f6" });
  });

  it("replaces anything that isn't a hex colour with the default, so no CSS can ride along", () => {
    const hostile = [
      "red",
      "rgb(0,0,0)",
      "#12345",
      "#1234567",
      "#fff; background: url(//evil.example/x)",
      "#fff}</style><script>alert(1)</script>",
      "var(--x)",
      "url(javascript:alert(1))",
      "",
      42,
      null,
    ];
    for (const value of hostile) {
      const parsed = parseEmbedAppearance({ mode: "custom", accent: value, background: value, text: value });
      expect(parsed.accent).toBe(DEFAULT_EMBED_APPEARANCE.accent);
      expect(parsed.background).toBe(DEFAULT_EMBED_APPEARANCE.background);
      expect(parsed.text).toBe(DEFAULT_EMBED_APPEARANCE.text);
    }
  });

  it("takes fonts from the allow-list by id and falls back to Inherit for anything else", () => {
    for (const id of Object.keys(EMBED_FONTS)) expect(parseEmbedAppearance({ font: id }).font).toBe(id);
    for (const value of ["Comic Sans MS", "inherit; background:red", "system-ui, sans-serif", "__proto__", "toString", 7]) {
      expect(parseEmbedAppearance({ font: value }).font).toBe("inherit");
    }
  });

  it("keeps the corner radius a whole number of pixels from 0 to 24", () => {
    expect(parseEmbedAppearance({ radius: 0 }).radius).toBe(0);
    expect(parseEmbedAppearance({ radius: 24 }).radius).toBe(24);
    expect(parseEmbedAppearance({ radius: "12" }).radius).toBe(12);
    for (const value of [-1, 25, 3.5, "wide", null, Number.NaN]) expect(parseEmbedAppearance({ radius: value }).radius).toBe(DEFAULT_EMBED_APPEARANCE.radius);
  });

  it("reads an unknown mode as Match my site", () => {
    expect(parseEmbedAppearance({ mode: "custom" }).mode).toBe("custom");
    expect(parseEmbedAppearance({ mode: "evil" }).mode).toBe("match");
  });

  it("validates through the schema the Server Action uses, refusing what the allow-lists refuse", () => {
    expect(embedAppearanceSchema.safeParse({ mode: "custom", accent: "#1f4e5f", background: "#ffffff", text: "#1a1a18", font: "serif", radius: 8 }).success).toBe(true);
    expect(embedAppearanceSchema.safeParse({ ...DEFAULT_EMBED_APPEARANCE, accent: "red" }).success).toBe(false);
    expect(embedAppearanceSchema.safeParse({ ...DEFAULT_EMBED_APPEARANCE, font: "Comic Sans MS" }).success).toBe(false);
  });
});

describe("scriptAppearance (#21)", () => {
  it("is just the mode for Match my site, whatever the custom values hold", () => {
    expect(scriptAppearance({ ...DEFAULT_EMBED_APPEARANCE, mode: "match", accent: "#ff0000" })).toEqual({ mode: "match" });
  });

  it("gives Custom its colours, an allow-listed font stack and the radius", () => {
    expect(scriptAppearance({ mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 })).toEqual({
      mode: "custom",
      accent: "#38bdf8",
      background: "#111318",
      text: "#f3f4f6",
      fontStack: EMBED_FONTS.serif.stack,
      radius: 16,
    });
  });

  it("leaves the font to the host page for Inherit from my site", () => {
    expect(scriptAppearance({ ...DEFAULT_EMBED_APPEARANCE, mode: "custom", font: "inherit" })).toMatchObject({ mode: "custom", fontStack: null });
  });

  it("re-validates its input, so a hand-built object can't carry CSS into the script", () => {
    const result = scriptAppearance({ mode: "custom", accent: "red;}", background: "#fff", text: "#000", font: "x", radius: 99 } as never);
    expect(result).toMatchObject({ accent: DEFAULT_EMBED_APPEARANCE.accent, background: "#ffffff", text: "#000000", fontStack: null, radius: DEFAULT_EMBED_APPEARANCE.radius });
  });
});

describe("the font allow-list and presets", () => {
  it("lists web-safe stacks without anything that could end a declaration", () => {
    expect(Object.keys(EMBED_FONTS)).toEqual(["inherit", "system", "serif", "mono"]);
    for (const [id, font] of Object.entries(EMBED_FONTS)) {
      expect(font.label.length).toBeGreaterThan(0);
      if (id === "inherit") expect(font.stack).toBeNull();
      else expect(font.stack).toMatch(/^[\w\s,'"-]+$/);
    }
  });

  it("offers Light and Dark starting points that are valid Custom appearances", () => {
    expect(EMBED_PRESETS.map((preset) => preset.id)).toEqual(["light", "dark"]);
    for (const preset of EMBED_PRESETS) expect(embedAppearanceSchema.safeParse({ ...DEFAULT_EMBED_APPEARANCE, ...preset.colors, mode: "custom" }).success).toBe(true);
  });
});
