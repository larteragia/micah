/**
 * The one place where AI at Work picks a color. Every color the panel shows
 * is either a token of the theme (`card`, `muted`, `foreground`...) or a role
 * of this palette, so each color keeps one meaning:
 *
 *   running  blue     something the model is doing right now
 *   done     green    finished
 *   error    red      a call that answered with an error
 *   created  orange   a file that did not exist before
 *   agent    indigo   a sub-agent working in the background
 *   accent   orange   the connected tab's name (owner, 20/12 11:2x): the steps of `created`, the name one step darker in the light themes; the lime bar of the estimate is the tabs' glow symbol, not a role (22/12)
 *   interrupted slate stopped before the end: not an error, not at work
 *   stale    meta     no line for over an hour
 *
 * The pair light/dark is picked by the variant the theme APPLIED, which is
 * the one `applyTheme` falls back to (a theme with no light variant is dark
 * even under a light mode), never by the `dark` class alone.
 *
 * The tones were chosen by measured contrast, not by name: on a light card
 * the 700 step clears 4.5:1 as text (the Apple literals do not: green #34C759
 * is 2.2:1), on a dark card the 400 step does. A pill's label sits on its own
 * tint, which costs contrast, so it takes the step that still clears 4.5:1
 * there. Two themes are declared exceptions because their own colors ask for
 * it: nord dark has a light card (#3b4252) and every 400 step falls below
 * 4.5:1 there, so it uses 300; kanagawa light has a yellow card on which
 * green-700 and orange-700 are 3.6:1 and 3.8:1, so they use 800. Its
 * `muted-foreground` (2.6:1), like the one of nord dark (4.1:1), never reaches
 * 4.5:1: meta information there is `foreground`, lighter by size and weight
 * only.
 *
 * Every class is written out: Tailwind only generates the classes it can
 * read in a source file, so none of them is assembled at runtime.
 */
import type { Theme } from "@/modules/theme";

/** What every clickable thing of the panel wears: the hand, and a focus ring drawn inside, where no box clips it. */
export const FOCO =
  "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary";

export type Variant = "light" | "dark";

export type PaletteRole =
  | "running"
  | "done"
  | "error"
  | "created"
  | "agent"
  | "attention";

/** Classes of one role: colored text, a pill, a type badge and a solid mark. */
export type PaletteTone = {
  /** Colored text on a card (signals, a title in error). */
  text: string;
  /** A pill whose label is the role's color: label on its own tint, >= 4.5:1. */
  pill: string;
  /** A small rounded badge with the role's icon on its tint, >= 3:1. */
  badge: string;
  /** The 2px left rail of a running row or card, on a card, >= 3:1. */
  rail: string;
  /** A dot or a bar in the role's color on a card, >= 3:1. */
  bg: string;
};

const LIGHT: Record<PaletteRole, PaletteTone> = {
  running: {
    text: "text-blue-700",
    pill: "bg-blue-500/10 text-blue-700",
    badge: "bg-blue-500/10 text-blue-700",
    rail: "border-l-blue-700",
    bg: "bg-blue-700",
  },
  done: {
    text: "text-green-700",
    pill: "bg-green-500/10 text-green-800",
    badge: "bg-green-500/10 text-green-700",
    rail: "border-l-green-700",
    bg: "bg-green-700",
  },
  error: {
    text: "text-red-700",
    pill: "bg-red-500/10 text-red-700",
    badge: "bg-red-500/10 text-red-700",
    rail: "border-l-red-700",
    bg: "bg-red-700",
  },
  created: {
    text: "text-orange-700",
    pill: "bg-orange-500/10 text-orange-800",
    badge: "bg-orange-500/10 text-orange-700",
    rail: "border-l-orange-700",
    bg: "bg-orange-700",
  },
  attention: {
    text: "text-amber-700",
    pill: "bg-amber-500/10 text-amber-800",
    badge: "bg-amber-500/10 text-amber-800",
    rail: "border-l-amber-700",
    bg: "bg-amber-700",
  },
  agent: {
    text: "text-indigo-700",
    pill: "bg-indigo-500/10 text-indigo-700",
    badge: "bg-indigo-500/10 text-indigo-700",
    rail: "border-l-indigo-700",
    bg: "bg-indigo-700",
  },
};

const DARK: Record<PaletteRole, PaletteTone> = {
  running: {
    text: "text-blue-400",
    pill: "bg-blue-500/15 text-blue-300",
    badge: "bg-blue-500/15 text-blue-400",
    rail: "border-l-blue-400",
    bg: "bg-blue-400",
  },
  done: {
    text: "text-green-400",
    pill: "bg-green-500/15 text-green-300",
    badge: "bg-green-500/15 text-green-400",
    rail: "border-l-green-400",
    bg: "bg-green-400",
  },
  error: {
    text: "text-red-400",
    pill: "bg-red-500/15 text-red-300",
    badge: "bg-red-500/15 text-red-400",
    rail: "border-l-red-400",
    bg: "bg-red-400",
  },
  created: {
    text: "text-orange-400",
    pill: "bg-orange-500/15 text-orange-300",
    badge: "bg-orange-500/15 text-orange-400",
    rail: "border-l-orange-400",
    bg: "bg-orange-400",
  },
  attention: {
    text: "text-amber-300",
    pill: "bg-amber-400/10 text-amber-300",
    badge: "bg-amber-400/10 text-amber-300",
    rail: "border-l-amber-400",
    bg: "bg-amber-400",
  },
  agent: {
    text: "text-indigo-400",
    pill: "bg-indigo-500/15 text-indigo-300",
    badge: "bg-indigo-500/15 text-indigo-400",
    rail: "border-l-indigo-400",
    bg: "bg-indigo-400",
  },
};

const ROLES: Record<Variant, Record<PaletteRole, PaletteTone>> = {
  light: LIGHT,
  dark: DARK,
};

/**
 * Theme and variant pairs whose own colors need another step. Keyed by
 * `<theme id>:<variant>`; each entry was measured against that theme's card.
 */
const TONE_OVERRIDES: Record<
  string,
  Partial<Record<PaletteRole, PaletteTone>>
> = {
  "nord:dark": {
    running: {
      text: "text-blue-300",
      pill: "bg-blue-500/15 text-blue-300",
      badge: "bg-blue-500/15 text-blue-300",
      rail: "border-l-blue-300",
      bg: "bg-blue-300",
    },
    done: {
      text: "text-green-300",
      pill: "bg-green-500/15 text-green-300",
      badge: "bg-green-500/15 text-green-300",
      rail: "border-l-green-300",
      bg: "bg-green-300",
    },
    error: {
      text: "text-red-300",
      pill: "bg-red-500/15 text-red-300",
      badge: "bg-red-500/15 text-red-300",
      rail: "border-l-red-300",
      bg: "bg-red-300",
    },
    created: {
      text: "text-orange-300",
      pill: "bg-orange-500/15 text-orange-300",
      badge: "bg-orange-500/15 text-orange-300",
      rail: "border-l-orange-300",
      bg: "bg-orange-300",
    },
    agent: {
      text: "text-indigo-300",
      pill: "bg-indigo-500/15 text-indigo-200",
      badge: "bg-indigo-500/15 text-indigo-300",
      rail: "border-l-indigo-300",
      bg: "bg-indigo-300",
    },
  },
  "kanagawa:light": {
    running: { ...LIGHT.running, pill: "bg-blue-500/10 text-blue-800" },
    done: {
      text: "text-green-800",
      pill: "bg-green-500/10 text-green-800",
      badge: "bg-green-500/10 text-green-800",
      rail: "border-l-green-800",
      bg: "bg-green-800",
    },
    error: { ...LIGHT.error, pill: "bg-red-500/10 text-red-800" },
    created: {
      text: "text-orange-800",
      pill: "bg-orange-500/10 text-orange-800",
      badge: "bg-orange-500/10 text-orange-800",
      rail: "border-l-orange-800",
      bg: "bg-orange-800",
    },
  },
  "nord:light": {
    done: {
      text: "text-green-800",
      pill: "bg-green-500/10 text-green-800",
      badge: "bg-green-500/10 text-green-800",
      rail: "border-l-green-800",
      bg: "bg-green-800",
    },
    created: {
      text: "text-orange-800",
      pill: "bg-orange-500/10 text-orange-800",
      badge: "bg-orange-500/10 text-orange-800",
      rail: "border-l-orange-800",
      bg: "bg-orange-800",
    },
  },
};

/**
 * "Interrompido" is neither the red of an error nor the blue of work being
 * done: a slate that sits quieter than the title. Measured like the roles:
 * light takes 600 (5.5:1 as text on the yellow card of kanagawa light, 4.98:1
 * as a pill there), dark takes 400, and nord dark takes 300 like its roles,
 * since 400 is 3.83:1 on its light card.
 */
const INTERRUPTED: Record<Variant, InterruptedTone> = {
  light: {
    text: "text-slate-600",
    pill: "bg-slate-500/10 text-slate-600",
    badge: "bg-slate-500/10 text-slate-600",
  },
  dark: {
    text: "text-slate-400",
    pill: "bg-slate-500/15 text-slate-300",
    badge: "bg-slate-500/15 text-slate-400",
  },
};

const INTERRUPTED_OVERRIDES: Record<string, InterruptedTone> = {
  "nord:dark": {
    text: "text-slate-300",
    pill: "bg-slate-500/15 text-slate-300",
    badge: "bg-slate-500/15 text-slate-300",
  },
};

/** Themes whose `muted-foreground` is below 4.5:1 on their own card. */
const META_IS_FOREGROUND = new Set(["kanagawa:light", "nord:dark"]);
/**
 * ...and under 3:1 on the recessed surface of the panel: there a title asked
 * for in a weak gray (owner, 20/12 11:2x) would not be read at all, so it
 * takes the text's own color. The two above, and everforest light (2.77:1)
 * and solarized light (2.18:1), measured on each theme's surface (E1 of the
 * headerbar card). Everywhere else the weak gray stays, as asked, even where
 * it reads 3.4 to 4.5:1: the exception is the owner's.
 */
const SOFT_TITLE_IS_FOREGROUND = new Set([
  "kanagawa:light",
  "nord:dark",
  "everforest:light",
  "solarized:light",
]);
/** ...and on the recessed surface of the panel, when that surface is `muted`. */
const META_ON_SURFACE_IS_FOREGROUND = new Set([
  "kanagawa:light",
  "nord:dark",
  "micah-default:light",
  "claude:light",
]);

/**
 * The class of the recessed panel surface. Cards sit on it, so it has to
 * tell from `card` (>= 1.05:1): `muted` in light themes, `background` in dark
 * ones, except where the theme makes those two equal or too close.
 */
const SURFACE_OVERRIDES: Record<string, string> = {
  "claude:dark": "bg-background",
  "kanagawa:light": "bg-background",
};

/** "Interrompido": colored text, a pill and a badge. No rail: a stopped thing is not at work. */
export type InterruptedTone = {
  /** Colored text on a card, >= 4.5:1. */
  text: string;
  /** A pill whose label is the tone's color on its own tint, >= 4.5:1. */
  pill: string;
  /** A small rounded badge with the icon on its tint, >= 3:1. */
  badge: string;
};

/** "Sem atividade": meta information, in the tone that already passes for the clock. */
export type StaleTone = {
  /** Colored text on a card, >= 4.5:1. */
  text: string;
  /** A pill with a hairline, its label in meta on the card, >= 4.5:1. */
  pill: string;
  /** A small rounded badge with the icon on the theme's `accent`, >= 3:1. */
  badge: string;
};

export type Palette = {
  [R in PaletteRole]: PaletteTone;
} & {
  /** A call or an agent stopped before the end. */
  interrupted: InterruptedTone;
  /** A call or an agent of a stream with no line for over an hour. */
  stale: StaleTone;
  variant: Variant;
  /** Recessed background the section cards sit on. */
  surface: string;
  /** Section card: opaque, one continuous corner, the theme's hairline. */
  card: string;
  /** Inset inside a card: a stage body, the detail block. */
  inset: string;
  /** Chip of a changed file: a recessed pill with a hairline, in every theme. */
  chip: string;
  /** On hover a row or a card lights its left rail: no background changes
   * under the texts, so nothing drops below 4.5:1 (on `accent` the green
   * signal is 4.2:1 in the light themes). */
  hoverRail: string;
  /** On hover a chip rises to the card's own color, where its signals pass. */
  chipHover: string;
  /** The signals inside a chip: the role's color at the step its surface asks for. */
  chipAdded: string;
  chipRemoved: string;
  chipCreated: string;
  /** Meta information inside a card: times, counts, the model. */
  meta: string;
  /** Meta information straight on the recessed surface. */
  metaSurface: string;
  /** Title of an action. */
  title: string;
  /**
   * The panel's own title, "AI at Work", in the weak gray the owner asked for
   * (20/12 11:2x: "de cinza fraquinho regular"): the theme's `muted-foreground`,
   * wherever that is still readable on the recessed surface.
   */
  titleSoft: string;
  /** The person's ask: medium weight, badge in the theme's primary color. */
  prompt: string;
  /** What the model said: same weight as a title, speech icon, no tint. */
  say: string;
  /** Neutral badge for what is done: the theme's `accent` with a meta icon. */
  neutralBadge: string;
  /** Pill of the status bar: card fill, hairline, meta label. */
  pill: string;
  /**
   * The orange the owner asked for (20/12 11:2x: "O nome da aba em laranja"):
   * the name of the connected tab as text, straight on the recessed surface
   * of the header, not on a card: measured there (E1 of the headerbar card),
   * the 700 step of the light themes gives 3.8 to 4.4:1 as text, so the name
   * takes 800 in the light themes (4.5:1 and up); in the dark themes the
   * steps of `created` pass as they are. The orange bar of the time estimate
   * that shared this role is gone (owner, 22/12: "localize e remova"); the
   * lime bar that replaced it is the glow of the tabs' own symbol
   * (globals.css, `--micah-glow-lime`), not a role of this palette.
   */
  accent: { text: string };
};

/** Shadow under the selected "AI at Work" tab; the one shadow of the module. */
export const AI_WORK_TAB_SHADOW = "shadow-[0_1px_2px_rgba(0,0,0,0.08)]";

/** Same fallback as `applyTheme`: the variant asked for, else dark, else light. */
export function appliedVariant(
  theme: Pick<Theme, "variants"> | null,
  mode: Variant,
): Variant {
  const variants = theme?.variants;
  if (!variants) return mode;
  if (variants[mode]) return mode;
  if (variants.dark) return "dark";
  if (variants.light) return "light";
  return mode;
}

export function paletteFor(
  theme: Pick<Theme, "id" | "variants"> | null,
  mode: Variant,
): Palette {
  const variant = appliedVariant(theme, mode);
  const key = theme ? `${theme.id}:${variant}` : `:${variant}`;
  const overrides = TONE_OVERRIDES[key] ?? {};
  const base = ROLES[variant];
  const roles = {} as { [R in PaletteRole]: PaletteTone };
  for (const role of Object.keys(base) as PaletteRole[]) {
    roles[role] = overrides[role] ?? base[role];
  }
  const meta = META_IS_FOREGROUND.has(key)
    ? "text-foreground"
    : "text-muted-foreground";
  const metaSurface = META_ON_SURFACE_IS_FOREGROUND.has(key)
    ? "text-foreground"
    : "text-muted-foreground";
  const recessed =
    SURFACE_OVERRIDES[key] ??
    (variant === "light" ? "bg-muted" : "bg-background");
  return {
    ...roles,
    interrupted: INTERRUPTED_OVERRIDES[key] ?? INTERRUPTED[variant],
    stale: {
      text: meta,
      pill: `border-border bg-card ${meta}`,
      badge: `bg-accent ${meta}`,
    },
    variant,
    surface: recessed,
    card: "border-border bg-card",
    inset: "bg-background",
    // A chip is a recessed pill on the card in the light themes too, so its
    // signals sit on `muted` there: the 800 step clears 4.5:1 on it.
    chip: `border-border/60 ${recessed}`,
    hoverRail: "hover:border-l-foreground",
    chipHover: "hover:border-border hover:bg-card",
    chipAdded: variant === "light" ? "text-green-800" : roles.done.text,
    chipRemoved: variant === "light" ? "text-red-800" : roles.error.text,
    chipCreated: variant === "light" ? "text-orange-800" : roles.created.text,
    meta,
    metaSurface,
    title: "text-foreground",
    titleSoft: SOFT_TITLE_IS_FOREGROUND.has(key)
      ? "text-foreground"
      : "text-muted-foreground",
    prompt: "text-foreground font-medium",
    say: "text-foreground",
    neutralBadge: `bg-accent ${meta}`,
    pill: `border-border bg-card ${meta}`,
    accent: {
      text: variant === "light" ? "text-orange-800" : roles.created.text,
    },
  };
}
