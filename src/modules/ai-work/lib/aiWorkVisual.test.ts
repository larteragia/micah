import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claude } from "@/modules/theme/themes/claude";
import { dracula } from "@/modules/theme/themes/dracula";
import { kanagawa } from "@/modules/theme/themes/kanagawa";
import { micahDefault } from "@/modules/theme/themes/micah-default";
import { nord } from "@/modules/theme/themes/nord";
import { describe, expect, it } from "vitest";
import {
  AI_WORK_TAB_SHADOW,
  appliedVariant,
  type Palette,
  type PaletteRole,
  paletteFor,
  type Variant,
} from "./palette";

const MODULE = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("palette: a light and a dark pair for every role", () => {
  const variants: [Variant, Variant][] = [["light", "dark"]];
  for (const [light, dark] of variants) {
    it(`${light} and ${dark} give every role a full tone, and not the same one`, () => {
      const l = paletteFor(micahDefault, light);
      const d = paletteFor(micahDefault, dark);
      for (const role of ROLES) {
        for (const key of TONE_KEYS) {
          expect(l[role][key], `${role}.${key} ${light}`).toMatch(/\S/);
          expect(d[role][key], `${role}.${key} ${dark}`).toMatch(/\S/);
        }
        expect(l[role].text).not.toBe(d[role].text);
        const roleText = /^text-(blue|green|red|orange|indigo)-\d+$/;
        expect(l[role].text).toMatch(roleText);
        expect(d[role].text).toMatch(roleText);
        expect(l[role].pill).toMatch(/^bg-[a-z]+-500\/\d+ text-[a-z]+-\d+$/);
        expect(l[role].badge).toMatch(/^bg-[a-z]+-500\/\d+ text-[a-z]+-\d+$/);
        expect(l[role].rail).toMatch(/^border-l-[a-z]+-\d+$/);
        expect(l[role].bg).toMatch(/^bg-[a-z]+-\d+$/);
      }
    });
  }

  it("keeps one meaning per color: blue running, green done, red error, orange created, indigo agent", () => {
    const p = paletteFor(claude, "light");
    expect(p.running.text).toBe("text-blue-700");
    expect(p.done.text).toBe("text-green-700");
    expect(p.error.text).toBe("text-red-700");
    expect(p.created.text).toBe("text-orange-700");
    expect(p.agent.text).toBe("text-indigo-700");
  });

  it("accent is the owner's orange: the steps of `created`, in every theme and variant", () => {
    // Owner, 20/12 11:2x: "O nome da aba em laranja". The name of the
    // tab sits on the recessed surface of the header, where the 700 step of
    // the light themes measured 3.8 to 4.4:1 as text: it takes 800 there.
    // The orange bar that shared this role is gone (owner, 22/12: "localize
    // e remova"); the lime bar that replaced it is the tabs' glow symbol
    // (globals.css), not a role of the palette.
    for (const theme of [micahDefault, claude, kanagawa, nord, dracula]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        expect(p.accent.text).toMatch(/^text-orange-\d+$/);
        expect((p.accent as unknown as { bar?: string }).bar).toBeUndefined();
        if (p.variant === "light")
          expect(p.accent.text).toBe("text-orange-800");
        else expect(p.accent.text, `${theme.id}:${mode}`).toBe(p.created.text);
      }
    }
    expect(paletteFor(null, "light").accent.text).toBe("text-orange-800");
    expect(paletteFor(null, "dark").accent.text).toBe("text-orange-400");
  });

  it("the title's weak gray is the theme's muted color wherever it can be read on the surface", () => {
    // Owner, 20/12 11:2x: "AI at Work de cinza fraquinho regular". Measured
    // on each theme's recessed surface: under 3:1 in everforest light and
    // solarized light, where the title takes the text's own color instead.
    for (const theme of [micahDefault, claude, dracula])
      for (const mode of ["light", "dark"] as const)
        expect(paletteFor(theme, mode).titleSoft, `${theme.id}:${mode}`).toBe(
          "text-muted-foreground",
        );
    expect(paletteFor(null, "dark").titleSoft).toBe("text-muted-foreground");
    expect(paletteFor(null, "light").titleSoft).toBe("text-muted-foreground");
    for (const [key, mode] of [
      ["everforest", "light"],
      ["solarized", "light"],
      ["kanagawa", "light"],
      ["nord", "dark"],
    ] as const)
      expect(paletteFor({ id: key, variants: {} }, mode).titleSoft).toBe(
        "text-foreground",
      );
    // Nord in its light variant keeps the weak gray.
    expect(paletteFor(nord, "light").titleSoft).toBe("text-muted-foreground");
  });

  it("interrupted is a slate quieter than the title, never the red of an error or the blue of work", () => {
    for (const theme of [micahDefault, claude, kanagawa, nord, dracula]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        expect(p.interrupted.text, `${theme.id}:${mode}`).toMatch(
          /^text-slate-\d+$/,
        );
        expect(p.interrupted.pill).toMatch(
          /^bg-slate-500\/\d+ text-slate-\d+$/,
        );
        expect(p.interrupted.badge).toMatch(
          /^bg-slate-500\/\d+ text-slate-\d+$/,
        );
        // Not a hue any other state owns.
        expect(p.interrupted.text).not.toMatch(
          /-(blue|green|red|orange|indigo)-/,
        );
      }
    }
    // Measured on each theme's own card: 600 clears 4.5:1 on the three light
    // cards, 400 on the dark ones except nord, whose card is light enough to
    // need 300 like its roles.
    for (const theme of [micahDefault, claude, kanagawa])
      expect(paletteFor(theme, "light").interrupted.text).toBe(
        "text-slate-600",
      );
    for (const theme of [micahDefault, claude, kanagawa, dracula])
      expect(paletteFor(theme, "dark").interrupted.text).toBe("text-slate-400");
    expect(paletteFor(nord, "dark").interrupted.text).toBe("text-slate-300");
    expect(paletteFor(nord, "dark").interrupted.pill).toBe(
      "bg-slate-500/15 text-slate-300",
    );
  });

  it("stale is the meta tone that already passes: the one of the clock", () => {
    for (const theme of [micahDefault, claude, kanagawa, nord, dracula]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        expect(p.stale.text, `${theme.id}:${mode}`).toBe(p.meta);
        expect(p.stale.badge).toBe(`bg-accent ${p.meta}`);
        expect(p.stale.pill).toBe(`border-border bg-card ${p.meta}`);
      }
    }
  });

  it("follows the variant the theme applied, like applyTheme does", () => {
    expect(appliedVariant(micahDefault, "light")).toBe("light");
    expect(appliedVariant(micahDefault, "dark")).toBe("dark");
    // Only a dark variant: dark even under a light mode.
    expect(appliedVariant(dracula, "light")).toBe("dark");
    expect(appliedVariant(dracula, "dark")).toBe("dark");
    // No variant at all: the root class decides.
    expect(appliedVariant({ variants: {} }, "light")).toBe("light");
    expect(appliedVariant(null, "dark")).toBe("dark");
    expect(paletteFor(dracula, "light").variant).toBe("dark");
    expect(paletteFor(dracula, "light").running.text).toBe(
      paletteFor(dracula, "dark").running.text,
    );
    expect(paletteFor(null, "light").surface).toBe("bg-muted");
    expect(paletteFor(null, "dark").surface).toBe("bg-background");
  });

  it("declared exceptions of the measured themes", () => {
    // nord dark: every 400 step is below 4.5:1 on its light card.
    const nordDark = paletteFor(nord, "dark");
    for (const role of ROLES) expect(nordDark[role].text).toMatch(/-300$/);
    // kanagawa light: green-700 and orange-700 are 3.6:1 and 3.8:1 on its yellow card.
    const kana = paletteFor(kanagawa, "light");
    expect(kana.done.text).toBe("text-green-800");
    expect(kana.created.text).toBe("text-orange-800");
    expect(kana.running.text).toBe("text-blue-700");
    // muted-foreground below 4.5:1: meta is foreground there.
    expect(kana.meta).toBe("text-foreground");
    expect(nordDark.meta).toBe("text-foreground");
    expect(paletteFor(claude, "light").meta).toBe("text-muted-foreground");
    // On the recessed surface of the light themes, muted-foreground is below 4.5:1.
    expect(paletteFor(claude, "light").metaSurface).toBe("text-foreground");
    expect(paletteFor(micahDefault, "light").metaSurface).toBe(
      "text-foreground",
    );
    expect(paletteFor(claude, "dark").metaSurface).toBe(
      "text-muted-foreground",
    );
  });

  it("surface tells from card where the theme makes muted and card too close", () => {
    expect(paletteFor(micahDefault, "light").surface).toBe("bg-muted");
    expect(paletteFor(claude, "dark").surface).toBe("bg-background");
    expect(paletteFor(kanagawa, "light").surface).toBe("bg-background");
    expect(paletteFor(nord, "dark").surface).toBe("bg-background");
    for (const theme of [micahDefault, claude, kanagawa, nord]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        expect(p.surface).not.toBe("bg-card");
        expect(p.card).toContain("bg-card");
        expect(p.inset).not.toContain("bg-card");
      }
    }
  });

  it("hover never changes the background under a text", () => {
    for (const theme of [micahDefault, claude, kanagawa, nord, dracula]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        expect(p.hoverRail).not.toMatch(/bg-/);
        // The chip's hover is the card's own color, where its signals were measured.
        expect(p.chipHover).toContain("hover:bg-card");
      }
    }
  });

  it("every class the palette hands out is a token or a role color", () => {
    const allowed =
      /^(?:hover:)?(?:text|bg|border-l|border)-(?:foreground|muted-foreground|card|background|muted|accent|border|primary|(?:blue|green|red|orange|indigo|slate)-\d+)(?:\/\d+)?$/;
    for (const theme of [micahDefault, claude, kanagawa, nord, dracula]) {
      for (const mode of ["light", "dark"] as const) {
        const p = paletteFor(theme, mode);
        const classes = [
          p.surface,
          p.card,
          p.inset,
          p.chip,
          p.hoverRail,
          p.chipHover,
          p.chipAdded,
          p.chipRemoved,
          p.chipCreated,
          p.meta,
          p.metaSurface,
          p.title,
          p.prompt,
          p.say,
          p.neutralBadge,
          p.pill,
          p.interrupted.text,
          p.interrupted.pill,
          p.interrupted.badge,
          p.stale.text,
          p.stale.pill,
          p.stale.badge,
          p.titleSoft,
          p.accent.text,
          ...ROLES.flatMap((role) => TONE_KEYS.map((key) => p[role][key])),
        ]
          .flatMap((text) => text.split(/\s+/))
          .filter((cls) => /^(?:hover:)?(?:text|bg|border)/.test(cls));
        for (const cls of classes)
          expect(cls, `${theme.id}:${mode} ${cls}`).toMatch(allowed);
      }
    }
    // Alpha is never applied to a text color.
    expect(AI_WORK_TAB_SHADOW).toMatch(/^shadow-\[/);
  });
});

const ROLES: PaletteRole[] = ["running", "done", "error", "created", "agent"];
const TONE_KEYS: (keyof Palette[PaletteRole])[] = [
  "text",
  "pill",
  "badge",
  "rail",
  "bg",
];

// ---------------------------------------------------------------------------
// What the module may not contain outside palette.ts
// ---------------------------------------------------------------------------

/** Every name of the Tailwind default palette. */
const TAILWIND_COLORS = [
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "white",
  "black",
];
/** Every utility family that takes a color. */
const COLOR_PREFIX =
  "(?:text|bg|border|border-[ltrbxy]|ring|ring-offset|fill|stroke|shadow|inset-shadow|text-shadow|divide|accent|caret|outline|outline-offset|decoration|from|via|to|placeholder)";

const COLOR_UTILITY = new RegExp(
  `\\b${COLOR_PREFIX}-(?:${TAILWIND_COLORS.join("|")})(?:-\\d+)?(?:\\/\\d+)?\\b`,
  "g",
);
/** A color written by hand in the usual families: hex, a color function, a CSS color name, a variable. */
const ARBITRARY_COLOR = new RegExp(
  `\\b${COLOR_PREFIX}-(?:\\[(?:#[0-9a-fA-F]{3,8}|rgba?\\([^)]*\\)|hsla?\\([^)]*\\)|oklch\\([^)]*\\)|oklab\\([^)]*\\)|color\\([^)]*\\)|color:[^\\]]*|[a-z]+)\\]|\\(--[\\w-]+\\))`,
  "g",
);
/** CSS color names a hand-written value could use. */
const CSS_COLOR_NAMES = new Set([
  ...TAILWIND_COLORS,
  "aliceblue",
  "antiquewhite",
  "aquamarine",
  "azure",
  "beige",
  "bisque",
  "blanchedalmond",
  "burlywood",
  "cadetblue",
  "chartreuse",
  "chocolate",
  "coral",
  "cornflowerblue",
  "cornsilk",
  "crimson",
  "darkblue",
  "darkcyan",
  "darkgoldenrod",
  "darkgray",
  "darkgreen",
  "darkgrey",
  "darkkhaki",
  "darkmagenta",
  "darkolivegreen",
  "darkorange",
  "darkorchid",
  "darkred",
  "darksalmon",
  "darkseagreen",
  "darkslateblue",
  "darkslategray",
  "darkslategrey",
  "darkturquoise",
  "darkviolet",
  "deeppink",
  "deepskyblue",
  "dimgray",
  "dimgrey",
  "dodgerblue",
  "firebrick",
  "floralwhite",
  "forestgreen",
  "gainsboro",
  "ghostwhite",
  "gold",
  "goldenrod",
  "greenyellow",
  "grey",
  "honeydew",
  "hotpink",
  "indianred",
  "indigo",
  "ivory",
  "khaki",
  "lavender",
  "lavenderblush",
  "lawngreen",
  "lemonchiffon",
  "lightblue",
  "lightcoral",
  "lightcyan",
  "lightgoldenrodyellow",
  "lightgray",
  "lightgreen",
  "lightgrey",
  "lightpink",
  "lightsalmon",
  "lightseagreen",
  "lightskyblue",
  "lightslategray",
  "lightslategrey",
  "lightsteelblue",
  "lightyellow",
  "limegreen",
  "linen",
  "maroon",
  "mediumaquamarine",
  "mediumblue",
  "mediumorchid",
  "mediumpurple",
  "mediumseagreen",
  "mediumslateblue",
  "mediumspringgreen",
  "mediumturquoise",
  "mediumvioletred",
  "midnightblue",
  "mintcream",
  "mistyrose",
  "moccasin",
  "navajowhite",
  "navy",
  "oldlace",
  "olive",
  "olivedrab",
  "orangered",
  "orchid",
  "palegoldenrod",
  "palegreen",
  "paleturquoise",
  "palevioletred",
  "papayawhip",
  "peachpuff",
  "peru",
  "pink",
  "plum",
  "powderblue",
  "rebeccapurple",
  "rosybrown",
  "royalblue",
  "saddlebrown",
  "salmon",
  "sandybrown",
  "seagreen",
  "seashell",
  "sienna",
  "silver",
  "skyblue",
  "slateblue",
  "slategray",
  "slategrey",
  "snow",
  "springgreen",
  "steelblue",
  "tan",
  "thistle",
  "tomato",
  "turquoise",
  "violet",
  "wheat",
  "whitesmoke",
  "yellowgreen",
]);
const COLOR_FUNCTION =
  /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|oklab\(|color\(|image:|url\(/;
/** Any utility with a hand-written value that carries a color, an image or a CSS color name in it. */
const ARBITRARY_ANY = /\b[a-z][a-z0-9-]*-\[([^\]]*)\]/g;
/** A font size by hand: 11 to 16 px, the range of the panel's sizes; nothing below 11. */
const ARBITRARY_TEXT = /\btext-\[([^\]]+)\]/g;
const TEXT_PX = /^(\d+)px$/;
const STYLE_WITH_COLOR_OR_SIZE =
  /\bstyle=\{\{[^}]*\b(?:color|fontSize|fontFamily|background|backgroundColor|borderColor|fill|stroke|opacity|boxShadow|textShadow|outline)\b/gs;
/** Every string literal, once comments are gone. */
const STRING_LITERAL = /"[^"\n]*"|'[^'\n]*'|`[^`]*`/g;
/** Every transition utility, of any property. */
const TRANSITION = /\btransition(?:-[a-z]+)*(?=[\s"'`]|-\[|$)/g;
const TOKEN_DURATION = /\bduration-\[var\(--dur-(?:fast|base|slow)\)\]/;

type Violation = { rule: string; where: string; proof: string };

/**
 * Blank every comment, keeping the lines: a class-looking word in a comment
 * is not code, and a `//` inside a string (a URL) does not start a comment.
 * A comment inside the expression of a template literal is still a comment.
 */
function stripComments(text: string): string {
  const out = text.split("");
  type State =
    | { kind: "string"; quote: string }
    | { kind: "template" }
    | { kind: "expression"; depth: number };
  const stack: State[] = [];
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const d = text[i + 1];
    const state = stack[stack.length - 1];
    const prose = state?.kind === "string" || state?.kind === "template";
    if (!prose && c === "/" && d === "/") {
      const end = text.indexOf("\n", i);
      blank(i, end === -1 ? text.length : end);
      i += 2;
    } else if (!prose && c === "/" && d === "*") {
      const end = text.indexOf("*/", i + 2);
      blank(i, end === -1 ? text.length : end + 2);
      i += 2;
    } else if (state?.kind === "string") {
      if (c === "\\") i++;
      else if (c === state.quote || c === "\n") stack.pop();
      i++;
    } else if (state?.kind === "template") {
      if (c === "\\") i += 2;
      else if (c === "`") {
        stack.pop();
        i++;
      } else if (c === "$" && d === "{") {
        stack.push({ kind: "expression", depth: 1 });
        i += 2;
      } else i++;
    } else if (state?.kind === "expression") {
      if (c === "{") state.depth++;
      else if (c === "}") {
        // Below the expression waits the template it belongs to: only leave.
        state.depth--;
        if (state.depth === 0) stack.pop();
      } else if (c === '"' || c === "'")
        stack.push({ kind: "string", quote: c });
      else if (c === "`") stack.push({ kind: "template" });
      i++;
    } else {
      if (c === '"' || c === "'") stack.push({ kind: "string", quote: c });
      else if (c === "`") stack.push({ kind: "template" });
      i++;
    }
  }
  return out.join("");
}

/** Every place a source breaks one of the rules, with the text that proves it. */
function violations(text: string, where = ""): Violation[] {
  const code = stripComments(text);
  const out: Violation[] = [];
  const lineOf = (index: number) => code.slice(0, index).split("\n").length;
  const add = (rule: string, index: number, proof: string) =>
    out.push({ rule, where: `${where}:${lineOf(index)}`, proof });

  for (const m of code.matchAll(COLOR_UTILITY))
    add("cor do Tailwind", m.index, m[0]);
  for (const m of code.matchAll(ARBITRARY_COLOR))
    add("cor arbitrária", m.index, m[0]);
  for (const m of code.matchAll(ARBITRARY_ANY)) {
    const value = m[1];
    const words = value.split(/[\s_,]+/).filter(Boolean);
    if (COLOR_FUNCTION.test(value) || words.some((w) => CSS_COLOR_NAMES.has(w)))
      add("cor arbitrária", m.index, m[0]);
  }
  for (const m of code.matchAll(ARBITRARY_TEXT)) {
    const px = TEXT_PX.exec(m[1]);
    if (!px || Number(px[1]) < 11 || Number(px[1]) > 16)
      add("tamanho de fonte", m.index, m[0]);
  }
  for (const m of code.matchAll(STYLE_WITH_COLOR_OR_SIZE))
    add(
      "style com cor ou tamanho",
      m.index,
      m[0].replace(/\s+/g, " ").slice(0, 60),
    );
  for (const m of code.matchAll(STRING_LITERAL)) {
    for (const t of m[0].matchAll(TRANSITION)) {
      if (!TOKEN_DURATION.test(m[0]))
        add(
          "transição sem duração",
          (m.index ?? 0) + (t.index ?? 0),
          m[0].slice(0, 60),
        );
    }
  }
  const textAlpha = /\btext-[a-z0-9-]+(?:-\d+)?\/(?:\d+|\[[^\]]*\])/g;
  for (const m of code.matchAll(textAlpha)) add("alfa em texto", m.index, m[0]);
  return out;
}

/** Every source of the module, subfolders included, except tests and palette.ts. */
function moduleSources(root = MODULE): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(?:tsx?|jsx?|mts|cts|mjs|cjs|css)$/.test(name)) continue;
      if (/\.test\.[cm]?[jt]sx?$/.test(name) || /\.spec\./.test(name)) continue;
      if (full === join(root, "lib", "palette.ts")) continue;
      out.push({
        file: full.slice(root.length + 1),
        text: readFileSync(full, "utf8"),
      });
    }
  };
  walk(root);
  return out;
}

describe("the rules catch what they forbid", () => {
  it("every Tailwind color, in every family that takes one", () => {
    const utilities = [
      "text-yellow-500",
      "text-pink-500",
      "bg-teal-100",
      "border-violet-500",
      "ring-rose-500",
      "border-l-cyan-500",
      "fill-lime-500",
      "stroke-fuchsia-500",
      "shadow-pink-500",
      "divide-red-500",
      "accent-rose-500",
      "caret-red-500",
      "outline-orange-500",
      "decoration-amber-500",
      "from-sky-500",
      "via-emerald-500",
      "to-slate-500",
      "placeholder-red-500",
      "bg-white",
      "text-black",
      "bg-gray-50",
      "ring-offset-red-500",
      "inset-shadow-red-500",
      "text-shadow-red-500",
      "bg-red-500/10",
      "hover:bg-red-500",
    ];
    for (const utility of utilities) {
      expect(
        violations(`className="${utility}"`).map((v) => v.rule),
        utility,
      ).toContain("cor do Tailwind");
    }
    const fine = [
      "text-foreground",
      "bg-muted",
      "bg-background",
      "bg-card",
      "bg-accent",
      "border-border",
      "border-l-foreground",
      "text-primary",
      "ring-primary/40",
      "hover:border-l-foreground",
      "text-muted-foreground",
    ];
    for (const utility of fine)
      expect(violations(`className="${utility}"`), utility).toEqual([]);
  });

  it("a color written by hand", () => {
    const utilities = [
      "text-[red]",
      "bg-[white]",
      "bg-[#fff]",
      "bg-[#1a2b3c]",
      "text-[rgb(1,2,3)]",
      "bg-[rgba(0,0,0,0.08)]",
      "bg-[hsl(120_50%_50%)]",
      "bg-[oklch(50%_0.1_200)]",
      "bg-[color:var(--x)]",
      "text-(--var)",
      "bg-(--my-color)",
      // A color inside any other hand-written value, or an image instead of a surface.
      "shadow-[0_1px_2px_rgba(0,0,0,0.08)]",
      "shadow-[0_0_0_1px_#fff]",
      "bg-[image:var(--x)]",
      "bg-[url(a.png)]",
      "outline-[2px_solid_red]",
      "outline-[2px_solid_#ff0000]",
      "from-[oklch(50%_0.1_200)]",
    ];
    for (const utility of utilities) {
      expect(
        violations(`className="${utility}"`).map((v) => v.rule),
        utility,
      ).toContain("cor arbitrária");
    }
    for (const fine of [
      "text-[11px]",
      "duration-[var(--dur-base)]",
      "max-h-[250px]",
      "max-h-[200px]",
      "max-h-[164px]",
      "min-h-[88px]",
      "border-[width:2px]",
      "grid-cols-[1fr_2fr]",
      "w-[45%]",
    ]) {
      expect(violations(`className="${fine}"`), fine).toEqual([]);
    }
  });

  it("a font size by hand, and any text under 11 px", () => {
    for (const bad of [
      "text-[9px]",
      "text-[10px]",
      "text-[0.6rem]",
      "text-[0.5em]",
      "text-[8.5px]",
      "text-[10.9px]",
      "text-[17px]",
    ]) {
      expect(
        violations(`className="${bad}"`).map((v) => v.rule),
        bad,
      ).toContain("tamanho de fonte");
    }
    // Titles are 12 px and up: 11 to 16 px is the panel's range.
    for (const ok of [
      "text-[11px]",
      "text-[12px]",
      "text-[13px]",
      "text-[14px]",
      "text-[16px]",
      "text-xs",
      "text-sm",
    ]) {
      expect(violations(`className="${ok}"`), ok).toEqual([]);
    }
  });

  it("style with a color or a font size", () => {
    for (const bad of [
      'style={{ color: "red" }}',
      "style={{ fontSize: 9 }}",
      "style={{ fontSize }}",
      'style={{ backgroundColor: "#fff" }}',
      'style={{ borderColor: "red" }}',
      "style={{ boxShadow }}",
      "style={{ outline }}",
      "style={{ opacity: 0.5 }}",
    ]) {
      expect(
        violations(`<span ${bad} />`).map((v) => v.rule),
        bad,
      ).toContain("style com cor ou tamanho");
    }
    expect(violations("<span style={{ width: 4 }} />")).toEqual([]);
  });

  it("a transition, of any property, that does not last a --dur-* token", () => {
    for (const bad of [
      'className="transition-colors"',
      'className="transition-colors hover:text-foreground"',
      'className="transition-all"',
      'className="transition-opacity"',
      'className="transition-transform"',
      'className="transition-shadow"',
      'className="transition-[height]"',
      "className='transition-colors'",
      'className="flex transition outline-none"',
    ]) {
      expect(
        violations(`<button ${bad} />`).map((v) => v.rule),
        bad,
      ).toContain("transição sem duração");
    }
    for (const ok of [
      'className="transition-colors duration-[var(--dur-base)]"',
      'className="transition-opacity duration-[var(--dur-fast)]"',
      'className="transition-transform duration-[var(--dur-slow)]"',
    ]) {
      expect(violations(`<button ${ok} />`), ok).toEqual([]);
    }
  });

  it("comments are not read as code, and a URL in a string is not a comment", () => {
    expect(
      violations(
        '// antes era "text-red-500"\nconst a = 1; /* bg-teal-100 text-[9px] */\n// style={{ fontSize: 9 }}\n/** shadow-[0_0_0_#fff] */',
      ),
    ).toEqual([]);
    const url = [
      'const u = "http://localhost:1420";',
      'const c = "text-red-500";',
      "const d = `bg-teal-100 $" + "{x}`;",
      "// text-[9px]",
    ].join("\n");
    expect(violations(url).map((v) => [v.where, v.proof])).toEqual([
      [":2", "text-red-500"],
      [":3", "bg-teal-100"],
    ]);
    // A comment inside a template expression is still a comment.
    const template = "const t = `$" + "{a /* text-red-500 */}bg-teal-100`;";
    expect(violations(template).map((v) => v.proof)).toEqual(["bg-teal-100"]);
    // A template inside the expression of another template.
    const nested =
      "const t = `$" + "{`x $" + "{y /* text-red-500 */}`}bg-teal-100`;";
    expect(violations(nested).map((v) => v.proof)).toEqual(["bg-teal-100"]);
    // The line numbers are the ones of the original text.
    expect(violations("a\nb\n// text-red-500\nbg-teal-100")[0].where).toBe(
      ":4",
    );
  });

  it("alpha over a text color", () => {
    const alpha = violations(
      'className="text-foreground/80 text-muted-foreground/70 text-red-700/85 text-foreground/[0.6]"',
    ).filter((v) => v.rule === "alfa em texto");
    expect(alpha.map((v) => v.proof)).toEqual([
      "text-foreground/80",
      "text-muted-foreground/70",
      "text-red-700/85",
      "text-foreground/[0.6]",
    ]);
    expect(
      violations('className="bg-primary/10 ring-primary/40 border-border/60"'),
    ).toEqual([]);
  });

  it("the walk reads every subfolder and skips tests and palette.ts", () => {
    const root = mkdtempSync(join(tmpdir(), "aiwork-walk-"));
    try {
      mkdirSync(join(root, "a", "b", "c"), { recursive: true });
      writeFileSync(join(root, "Top.tsx"), "export const a = 1;\n");
      writeFileSync(join(root, "a", "mid.mjs"), "export const b = 1;\n");
      writeFileSync(
        join(root, "a", "b", "c", "deep.css"),
        ".x { color: red; }\n",
      );
      writeFileSync(join(root, "a", "b", "x.test.ts"), "text-yellow-500\n");
      writeFileSync(join(root, "a", "b", "x.spec.ts"), "text-yellow-500\n");
      mkdirSync(join(root, "lib"));
      writeFileSync(join(root, "lib", "palette.ts"), "text-yellow-500\n");
      writeFileSync(join(root, "notes.txt"), "text-yellow-500\n");
      const found = moduleSources(root)
        .map((f) => f.file)
        .sort();
      expect(found).toEqual(["Top.tsx", "a/b/c/deep.css", "a/mid.mjs"]);
      expect(
        violations(readFileSync(join(root, "a", "b", "x.test.ts"), "utf8")),
      ).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the module outside palette.ts", () => {
  const files = moduleSources();

  it("is scanned, AiWorkTab.tsx and the lib folder included", () => {
    const names = files.map((f) => f.file);
    expect(names).toContain("AiWorkTab.tsx");
    expect(names).toContain("AiWorkArea.tsx");
    expect(names).toContain("lib/fold.ts");
    expect(names).toContain("lib/useWorkFeed.ts");
    expect(names).not.toContain("lib/palette.ts");
    expect(names.filter((n) => /\.test\./.test(n))).toEqual([]);
  });

  it("has no color utility, no color by hand, no alpha on text, no size by hand, no style with color, no transition without a token duration", () => {
    for (const { file, text } of files) {
      expect(violations(text, file), file).toEqual([]);
    }
  });

  it("spins only with motion-reduce:animate-none, in the same class string", () => {
    const literal = /["'`]([^"'`]*animate-spin[^"'`]*)["'`]/g;
    let found = 0;
    for (const { file, text } of files) {
      for (const m of text.matchAll(literal)) {
        found++;
        expect(m[1], `${file}: spinner`).toContain(
          "motion-reduce:animate-none",
        );
      }
      expect(text, `${file}: bare animate-spin`).not.toMatch(
        /animate-(?!spin|none)[a-z]/,
      );
    }
    expect(found).toBeGreaterThan(0);
  });

  it("keeps every list newest on top: no flex-col-reverse, no reverse, no unshift anywhere in the module", () => {
    // The order of the panel is the owner's explicit choice (19/12: "o que
    // fica no topo das caixas: mais novo ou mais antigo?" answered MAIS NOVO
    // NO TOPO), locked by aiWorkOrder.test.ts over the zones, the rows of a
    // card and the files of "Modificações". This is the tripwire that keeps
    // any other file of the module from flipping a list behind that lock.
    for (const { file, text } of files) {
      const hit = /flex-col-reverse|\.reverse\(|\bunshift\s*\(/.exec(
        stripComments(text),
      );
      expect(hit, `${file}: ${hit?.[0] ?? ""}`).toBeNull();
    }
  });

  it("AiWorkArea: the zones, timestamps, signals and sizes the design asks for", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    expect(area).toContain("data-ai-work-zone={zone}");
    expect(area).toContain('zone="now"');
    expect(area).toContain('zone="done"');
    expect(area).toContain("data-ai-work-ts=");
    expect(area).toContain("data-ai-work-list");
    expect(area).toContain("data-ai-work-empty={title}");
    expect(area).toContain("tabular-nums");
    // The title is regular since 20/12 11:2x ("cinza fraquinho regular").
    expect(area).toMatch(/text-\[13px\] font-normal/);
    expect(area).not.toMatch(/text-\[13px\] font-semibold/);
    expect(area).toContain("text-xs");
    expect(area).toContain("text-[11px]");
    // The owner's briefing (23/12): header, Requisições, Em segundo plano and
    // Modificações are 200 px each, empty or full; "Feito" takes the rest.
    expect(area).toContain('cn("h-[200px] shrink-0", semConversa && "order-1")');
    expect(area.match(/className=\{caixa\}/g)).toHaveLength(3);
    expect(area).not.toMatch(/h-\[300px\]|max-h-\[200px\]/);
    expect(area).toContain("min-h-[132px]");
    // WebKitGTK does not scale rem under CSS zoom: the panel spaces in px.
    expect(area).toContain("[--spacing:4px]");
    expect(area).toContain("flex-1");
    expect(area).toContain("splitZones(");
    // REESCRITO card 6: o Feito é cortado por grupos, com o botão dos N antes.
    expect(area).toContain("clipDoneGroups(");
    expect(area).toContain("feitoGroups(");
    expect(area).toContain("Mostrar as {hidden} ações anteriores");
    expect(area).toContain("paletteFor(");
    // The zeros of the signals stay: the proof reads "+n" and "-n" as text.
    expect(area).toContain("+{item.change.added}");
    expect(area).toContain("-{item.change.removed}");
    // REESCRITO card 6: Modificações é linha por edição (uma por parte),
    // com o clique que relocaliza — os totais vêm da linha.
    expect(area).toContain("+{row.added}");
    expect(area).toContain("-{row.removed}");
    expect(area).toContain("editRowsFrom(");
    expect(area).toContain("localizar(");
    // Done is green by icon and by color.
    expect(area).toMatch(/Tick02Icon[\s\S]{0,80}palette\.done\.text/);
    // A card never tied to a call says so.
    expect(area).toContain("sem delegação");
    // The chips scroll with the body of their box; the panel scrolls in a short window.
    expect(area).not.toContain("max-h-[164px]");
    expect(area).toMatch(/flex-col gap-2 overflow-y-auto p-2/);
    expect(area).not.toContain("overflow-visible");
  });

  it("Modificações (correção 3b): nome de sub-agente, o porquê do —, o selo que sai e o cabeçalho honesto", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    // T4: a linha de edição de sub-agente mostra o nome dele, com o mesmo
    // componente e cor dos nomes no painel.
    expect(area).toContain("data-ai-work-row-agent=");
    expect(area).toMatch(/data-ai-work-row-agent=[\s\S]{0,300}palette\.agent\.badge/);
    // T5: o "—" nunca é calado; o title diz o porquê. Emenda L1: o title dos
    // dois casos de trecho (com e sem linha) é verdadeiro para arquivo
    // grande ou binário também — o clique deles não procura nada.
    expect(area).toContain("Sem referência no transcript");
    expect(area).toContain(
      "procura o trecho (grande ou binário abre no começo)",
    );
    expect(area).toContain(
      "procura o lugar de hoje (grande ou binário abre nesta linha)",
    );
    // T9: o clique que acha o arquivo tira o selo "apagado" (4b: o caminho é
    // o abrirNoLugar partilhado com as linhas de comando — a chave é `key`).
    expect(stripComments(area)).toContain("delete(key)");
    // T10: o botão de recolher diz o seu estado; cabeçalho sem pedido lido é
    // texto, não um botão que não faz nada.
    expect(area).toContain("aria-expanded={!closed}");
    expect(area).toContain("pedido === undefined");
  });

  it("Modificações (etapa 4): a linha de comando na mesma lista, com o title do H13", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    expect(area).toContain("linhasDeComando(");
    // H13: é o que se mede.
    expect(area).toContain("mudou durante o comando: ");
    // Os selos com ícone, na linha: comando, novo, apagado, autoria incerta,
    // varredura incompleta — e o "+N arquivos" do teto.
    for (const texto of ["comando", "novo", "apagado", "autoria incerta", "varredura incompleta"])
      expect(area, texto).toMatch(new RegExp(`>\\s*${texto}\\s*<`));
    const join = files.find((f) => f.file.endsWith("mudancas.ts"))?.text ?? "";
    expect(join).toMatch(/\+\$\{mais\} arquivos/);
  });

  it("Modificações (correção 4b): o clique do comando é o mesmo caminho seguro das edições, e o +N arquivos abre o Leitor", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    // U8: sem âncora, o localizar das edições — o arquivo que sumiu depois
    // abre o Leitor com "apagado", nunca o editor com um caminho morto.
    expect(area).toContain(
      "void abrirNoLugar(row.path, { line: row.line }, row.item.id, row.key)",
    );
    // U5: o gancho já disse apagado, ou a linha é o "+N arquivos" — nenhum
    // arquivo próprio: o Leitor do comando o segura.
    expect(area).toMatch(/if \(row\.deleted \|\| row\.path === ""\)/);
    // E a lista inteira sai do mesmo merge com a hora (U1), com o teto de
    // linhas e o botão de Feito (U9).
    expect(area).toContain("const BOTAO_MAIS =");
    expect(area).toContain("Mostrar as {modHidden} anteriores");
  });

  it("Modificações (emenda L5): o clique que resolve tarde só abre na vista e na vez dele", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    // A vista do clique (a aba e a sessão que o painel mostra, o mesmo
    // `listed` que recomeça a lista) fica presa antes da corrida, e a vez é
    // contada: na resolução, só o último clique e só na mesma vista passam —
    // nem o Leitor da outra aba é tocado. Cheque de fonte, declarado: a
    // suíte renderiza estático, sem DOM, e não há clique de verdade aqui.
    expect(area).toContain("const vista = listed.current;");
    expect(area).toContain("const clique = ++cliques.current;");
    expect(stripComments(area)).toContain(
      "if (clique !== cliques.current || vista !== listed.current) return;",
    );
  });

  it("AiWorkArea: every time is São Paulo's, the states say their word, and the proof's hooks are there", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    // No time is read in the machine's zone anywhere in the module.
    for (const { file, text } of files)
      expect(text, file).not.toMatch(
        /toLocaleTimeString|toLocaleDateString|toLocaleString\(/,
      );
    expect(area).toContain("formatClock(");
    expect(area).toContain("data-ai-work-tz={SAO_PAULO_TZ}");
    expect(area).toContain("data-ai-work-clock");
    // The owner removed the live pill, the loose timezone label and the
    // running-Claude origin: none of the three texts may come back, in the
    // file the header lives in as in the one it used to.
    for (const { file, text } of files) {
      expect(text, `${file}: Horário de Brasília`).not.toContain(
        "Horário de Brasília",
      );
      expect(text, `${file}: ao vivo`).not.toContain("ao vivo");
      expect(text, `${file}: origem`).not.toContain(
        "do Claude rodando no painel",
      );
    }
    expect(area).toContain("formatClock(");
    // The call for attention lives in the layer of the model (HeaderFacts.tsx),
    // not on the title's line; the clock of the last work left the header.
    expect(stripComments(area)).not.toContain("Precisa de você");
    expect(
      files.find((f) => f.file === "HeaderFacts.tsx")?.text ?? "",
    ).toContain("Precisa de você");
    expect(area).toContain("Sessão trocada para");
    // B1: fixed boxes with max heights and a collapse per section.
    expect(area).toContain("data-ai-work-collapsed=");
    expect(area).toContain("Requisições");
    expect(area).toContain("data-ai-work-req-status={item.status}");
    // B2: the curated name chips on the sub-agent lines; the model hidden,
    // not deleted (data attributes keep it for the proof).
    expect(area).toContain("data-ai-work-agent-name={name ??");
    expect(area).toContain("data-ai-work-stage-model={stage.model ??");
    // B3: timer, flash class, search and the N-news chip.
    expect(area).toContain("data-ai-work-timer");
    expect(area).toContain("aiwork-flash");
    expect(area).toContain("data-ai-work-search={query}");
    expect(area).toContain("data-ai-work-novos={pendingNew}");
    expect(area).toContain("data-ai-work-peek={peekStage.agent}");
    expect(area).toContain("data-ai-work-status={item.status}");
    expect(area).toContain("data-ai-work-stage-status={stage.status}");
    expect(area).toContain("data-ai-work-stale=");
    expect(area).toContain("interrompido");
    expect(area).toContain("encerrou sem aviso");
    expect(area).toContain("sem como confirmar");
    expect(area).toContain("data-ai-work-calado=");
    expect(area).toContain("Nada em andamento");
    expect(area).toContain('zone="now"');
    expect(area).toContain('zone="done"');
  });

  it("the title's line: the title in a weak gray and a regular weight, the model's name at its opposite side (owner, 22/12)", () => {
    // "Vamos colocar o nome AI at Work de cinza fraquinho regular, e nada
    // escrito do lado disso como está ali. O nome da aba em laranja." The
    // owner moved the model's name to this line on 22/12 — its opposite
    // side, near the right edge — replacing the alone-line of 20/12. What
    // stood beside the title before (the session's description with its
    // rename, the clock of the last work, the call for attention) may not
    // come back there under another name.
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    const at = area.indexOf('data-ai-work-layer="title"');
    expect(at).toBeGreaterThan(-1);
    const line = area.slice(
      area.lastIndexOf("<div", at),
      area.indexOf('data-ai-work-layer="tab"'),
    );
    expect(line.match(/<h1/g)).toHaveLength(1);
    expect(line).toMatch(
      /<h1\s+className=\{cn\(\s*"[^"]*font-normal",\s*palette\.titleSoft,?\s*\)\}\s*>\s*AI at Work\s*<\/h1>/,
    );
    expect(line).not.toMatch(
      /font-semibold|<input|data-ai-work-(desc|last-action|attention|tab-name)/,
    );
    // The model's name: on this line, pushed to the right edge, the pill the
    // badge wore where it used to sit. The call for attention never comes
    // back beside the title.
    expect(line).toContain("data-ai-work-model-name={facts.model}");
    expect(line).toMatch(
      /data-ai-work-model-name=\{facts\.model\}[\s\S]{0,240}?ml-auto/,
    );
    for (const { file, text } of files) {
      expect(text, `${file}: description`).not.toMatch(
        /SessionDescription|data-ai-work-desc/,
      );
      expect(text, `${file}: clock of the last work`).not.toContain(
        "data-ai-work-last-action",
      );
    }
    expect(files.map((f) => f.file)).not.toContain("SessionDescription.tsx");
    expect(existsSync(join(MODULE, "SessionDescription.tsx"))).toBe(false);
    // The name of the tab wears the palette's orange, nothing by hand.
    expect(area).toMatch(
      /data-ai-work-tab-name=\{scope\.tabTitle \?\? ""\}[\s\S]{0,400}?palette\.accent\.text/,
    );
    // The call for attention keeps the header's last line's right end — the
    // line that stopped being the model's and became the estimate's (22/12).
    const facts = files.find((f) => f.file === "HeaderFacts.tsx")?.text ?? "";
    expect(
      files
        .filter((f) => f.text.includes('data-ai-work-attention="1"'))
        .map((f) => f.file),
    ).toEqual(["HeaderFacts.tsx"]);
    expect(facts.indexOf('data-ai-work-attention="1"')).toBeGreaterThan(
      facts.indexOf('data-ai-work-layer="estimate"'),
    );
    expect(facts).toMatch(
      /data-ai-work-attention="1"[\s\S]{0,200}?ml-auto[\s\S]{0,40}?shrink-0/,
    );
  });

  it("the header is five layers in the owner's order, in a block of 200 px; 'Em segundo plano' is a box of 200 px that never folds", () => {
    // Owner, 20/12 00:06: "Entao na ordem: AI at Work, Nome da aba exato, A
    // última requisição se aberto ou fechado, Nome do modelo. Tudo em 200px de
    // altura"; 00:10: "tamanho fixo de 300px também mesmo que fique vazio a
    // maior parte do tempo ... com barra de rolagem"; 11:2x: "Abaixo disso
    // uma barra laranja de 2px de altura ... com a estimativa de 0 a 100% o
    // tempo para finalizar a última task" — the bar, between the request and
    // the model; 22/12: the model's name up to the title's line, the lime bar
    // at the percent's side, the estimate where the model's name was.
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    const facts = files.find((f) => f.file === "HeaderFacts.tsx")?.text ?? "";
    // The panel's own header, not the title bar of a box.
    const marked = area.indexOf('data-ai-work-header=""');
    expect(marked).toBeGreaterThan(-1);
    const open = area.lastIndexOf("<header", marked);
    const close = area.indexOf("</header>", open);
    const header = area.slice(open, close);
    const layers = (text: string) =>
      [...text.matchAll(/data-ai-work-layer="([a-z]+)"/g)].map((m) => m[1]);
    // A fixed block, a column: the order in the source is the order on screen.
    const classes = /\{cn\(\s*"([^"]*)"/.exec(header)?.[1] ?? "";
    expect(classes.split(/\s+/)).toEqual(
      expect.arrayContaining(["h-[200px]", "shrink-0", "flex-col"]),
    );
    expect(classes).not.toMatch(/max-h-|min-h-\[|flex-col-reverse/);
    expect(layers(header)).toEqual(["title", "tab"]);
    expect(layers(facts)).toEqual(["request", "progress", "estimate"]);
    // The last three layers are HeaderFacts', the last thing in the header.
    const last = header.lastIndexOf("<HeaderFacts");
    expect(last).toBeGreaterThan(
      header.lastIndexOf('data-ai-work-layer="tab"'),
    );
    expect(header.slice(last)).not.toContain("data-ai-work-layer");
    // Every layer stays inside the block, whatever it has to say.
    for (const layer of ["title", "tab"])
      expect(header).toMatch(
        new RegExp(
          `data-ai-work-layer="${layer}"[\\s\\S]{0,200}?overflow-hidden`,
        ),
      );
    for (const layer of ["request", "estimate"])
      expect(facts).toMatch(
        new RegExp(
          `data-ai-work-layer="${layer}"[\\s\\S]{0,420}?overflow-hidden`,
        ),
      );
    // The percent's layer is the one that clips nothing (owner, 23/12: "ao
    // dar zoom o % vai sumindo, precisa subir ele" — its digits lost their
    // feet to the old overflow-hidden whenever the webview zoomed). Scoped to
    // the layer's own class attribute, so the window never reaches the
    // neighbours'.
    expect(
      /data-ai-work-layer="progress" className="[^"]*overflow-hidden/.exec(
        facts,
      ),
    ).toBeNull();
    // The title, the name of the tab, the request and the estimate are each
    // said once — the title's line carries the model's name with it.
    expect(header).toContain("AI at Work");
    expect(header).toContain('{scope.tabTitle ?? "aba"}');
    expect(header).toContain("data-ai-work-model-name={facts.model}");
    expect(facts).toContain("Última requisição:");
    expect(facts).toContain("{estimate}");
    // The orange bar of the estimate is gone; the percent's line is 12 px
    // (the percent rose a little) — held as a floor now, so a zoomed webview
    // can grow it a hair instead of cutting the digits (owner, 23/12).
    expect(facts).not.toMatch(/h-3\.5/);
    expect(facts).toMatch(
      /data-ai-work-layer="progress"[\s\S]{0,420}?"min-h-3 /,
    );
    expect(facts).not.toMatch(
      /data-ai-work-layer="progress"[\s\S]{0,420}?"h-3 /,
    );
    // "Em segundo plano": one fixed height, no fold of its own, a body that
    // scrolls inside (Section's).
    const boxAt = area.indexOf('title="Em segundo plano"');
    expect(boxAt).toBeGreaterThan(-1);
    const start = area.lastIndexOf("<Section", boxAt);
    const box = area.slice(start, area.indexOf("</Section>", boxAt));
    expect(box).toContain("className={caixa}");
    expect(box).toContain('zone="now"');
    expect(box).not.toMatch(/max-h-|sectionKey/);
    expect(area).not.toContain('sectionKey="agora"');
    // It is behind no condition: the box is there, session or not.
    expect(area.slice(start - 40, start)).toMatch(/<\/Section>\s*$/);
    expect(area).not.toMatch(/showingItems/);
    // The card of an agent says what it is doing, and waits in its own word.
    expect(area).toContain("stageAction(stage)");
    expect(area).toContain("data-ai-work-stage-doing={doing}");
    expect(area).toContain('"em segundo plano"');
    expect(area).toContain("data-ai-work-stage-waiting={waiting");
  });

  it("the tab's semaphore reaches the header: the estimate layer names its reason, the attention keeps the right end (card 5)", () => {
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    const facts = files.find((f) => f.file === "HeaderFacts.tsx")?.text ?? "";
    // The panel computes the tab's own semaphore over the reading it
    // publishes, with the waits of the plugin and the gates of the delivery.
    expect(area).toContain("const semaforoDaAba = useMemo(");
    expect(area).toContain("semaforo({");
    expect(area).toContain("useAtencaoStore");
    expect(area).toContain("seenBySession");
    // The reason and the color go to the header as props.
    expect(area).toMatch(
      /cor=\{semaforoDaAba\.cor\}\s+motivo=\{semaforoDaAba\.motivo\}\s+\/>/,
    );
    // The chip of the reason sits in the estimate's layer, before the
    // attention's right end.
    const estimate = facts.indexOf('data-ai-work-layer="estimate"');
    const motivoAt = facts.indexOf('data-ai-work-motivo={motivo}');
    expect(estimate).toBeGreaterThan(-1);
    expect(motivoAt).toBeGreaterThan(estimate);
    expect(motivoAt).toBeLessThan(facts.indexOf('data-ai-work-attention="1"'));
    // The lilás of the agents' role names the reason; the "pronta" wears the
    // created orange.
    expect(facts).toMatch(
      /cor === "laranja" \? palette\.created\.pill : palette\.agent\.pill/,
    );
  });

  it("'Em segundo plano' holds every agent in execution, the ones in the background included: a card with its name, what it was asked and what it is doing", () => {
    // Owner, 20/12 07:2x, over the installed 0.8.32: "o Sendo feito agora não
    // aparece mais os agentes em execução e o que eles estão fazendo e seus
    // nomes aleatórios" (measured: box 0 and "Feito 247" with an executor
    // really working). The lock on what puts them back.
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    const feed = files.find((f) => f.file === "lib/useWorkFeed.ts")?.text ?? "";
    const workers = files.find((f) => f.file === "lib/workers.ts")?.text ?? "";
    // The card of a worker (a command still out, an AI a tool launched) is
    // the sub-agent's own: the name of the roster, the title, the action.
    expect(area).toContain("const worker = stage.worker;");
    expect(area).toContain('data-ai-work-stage-kind={worker?.kind ?? "agent"}');
    expect(area).toContain("data-ai-work-stage-task-id={worker?.taskId}");
    expect(area).toContain("data-ai-work-stage-session={worker?.session}");
    expect(area).toContain("`há ${" + "since}`");
    // A worker running says "em segundo plano", whatever it waits for, and
    // its clock counts from the call that launched it.
    expect(area).toContain("worker?.since ??");
    expect(area).toContain(
      'worker?.kind === "task" ? undefined : stageAction(stage)',
    );
    // The card of every worker goes by a name the app gave, as a sub-agent's.
    expect(area).toContain("useAgentNames(view.sessionId, stagesAll)");
    // The sources the measurement found: the task the harness still has out
    // (the transcript's own record), the AI sessions a tool launched (the
    // live system), and what the task printed (the harness's output file).
    expect(feed).toContain('invoke("claude_executors")');
    expect(feed).toContain('invoke("claude_task_output", { path })');
    expect(workers).toContain("CLAUDE_CODE_SESSION_ID");
    // Only what THIS session launched is a card here.
    expect(feed).toContain("info.launcher.toLowerCase() !== shown");
    // The row of a command still out is not left reading done at its placeholder.
    expect(feed).toContain("this.liveTask(source, workers.tasks)");
    expect(feed).toContain("this.publishWorkers(now, endedByTask)");
    // The card is in the count of what is in the background.
    expect(feed).toContain("backgroundAgents: working + workers.alive");
    // A task ends at the harness's notice; an executor when its process ends.
    expect(feed).toContain("stream.ended = true");
    // The tie of an executor to its call is by the executor's own request.
    expect(workers).toContain("export function callForExecutor(");
  });

  it("the header is about ONE tab: no strip of every tab anywhere in the module", () => {
    // The strip of the other tabs (A2 of the redesign, 19/12 13:29) is what
    // the owner rejected at 21:2x: "o nome da aba respectiva apenas e não de
    // todas" (print of the chips under the header, on the installed 0.8.28).
    // It left with everything only it used; none of it may come back under
    // another name.
    expect(files.map((f) => f.file)).not.toContain("TabStrip.tsx");
    expect(existsSync(join(MODULE, "TabStrip.tsx"))).toBe(false);
    for (const { file, text } of files) {
      expect(text, `${file}: strip`).not.toMatch(
        /TabStrip|otherTabs|onSelectTab|data-ai-work-strip/,
      );
      // The per-pty carimbo of the last signal had the strip as its only reader.
      expect(text, `${file}: lastAt`).not.toMatch(/\blastAt\b|\bageText\(/);
    }
    const app = readFileSync(
      join(MODULE, "..", "..", "app", "App.tsx"),
      "utf8",
    );
    expect(app).not.toMatch(/aiWorkOtherTabs|otherTabs=|onSelectTab=/);
    // The name has ONE source: the function that reads the tab lists' own
    // label (scopeTabName, lib/sessionPick.ts). App.tsx does not read the
    // tab's `title` for it: that is the name of the day the tab was opened or
    // restored, which the lists stop showing after a cd or a cleared name, and
    // the header said it where they said another thing (owner, 19/12 22:2x:
    // "tem que levar o nome exato da aba que está conectada").
    expect(app).toContain("tabTitle: scopeTabName(tabs, aiWorkTabId)");
    expect(app).not.toMatch(/tabTitle: [^\n]*(customTitle|\.title\b)/);
    const pick = files.find((f) => f.file === "lib/sessionPick.ts")?.text ?? "";
    expect(pick).toContain("labelFor(tab)");
    // The panel is told of one tab only: its scope. Nothing else comes in.
    const area = files.find((f) => f.file === "AiWorkArea.tsx")?.text ?? "";
    expect(area).toMatch(
      /export type AiWorkAreaProps = \{\s+active: boolean;\s+scope: TabScope;\s+\/\*\* The sessions of the terminal tabs, bound now; the watch adds the recent\s+\* ones and re-syncs as tabs come and go \(abas futuras cobertas\)\. \*\/\s+tabSessions\?: readonly string\[\];\s+onOpenFile: \(path: string, line\?: number\) => void;\s+\};/,
    );
    // ...and says of it: the name (the scope's own), and from the session the
    // model and the last request, both decided by lib/header.ts.
    expect(area).toContain('data-ai-work-tab-name={scope.tabTitle ?? ""}');
    expect(area).toContain('{scope.tabTitle ?? "aba"}');
    expect(area).toMatch(
      /headerFacts\(\{\s*model: view\.model,\s*items,\s*sessionId: view\.sessionId,\s*gates: gates \?\? undefined,\s*\}\)/,
    );
    // The model's name went up to the title's line (owner, 22/12): it is no
    // longer a prop of HeaderFacts.
    expect(area).toMatch(/<HeaderFacts\s+lastRequest=\{facts\.lastRequest\}/);
    const facts = files.find((f) => f.file === "HeaderFacts.tsx")?.text ?? "";
    expect(facts).not.toContain("data-ai-work-model-name");
    expect(area).toContain("data-ai-work-model-name={facts.model}");
    expect(facts).toContain("data-ai-work-last-request={lastRequest.title}");
    expect(facts).toContain(
      "data-ai-work-last-request-status={lastRequest.status}",
    );
    expect(facts).toContain("Última requisição:");
  });
});
