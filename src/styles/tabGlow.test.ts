import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The glow of a tab's icon is paint and nothing else: the column of tabs
 * must measure the same lit or dark. This reads the stylesheet and refuses
 * any property that could move a row.
 */
const css = readFileSync(join(__dirname, "globals.css"), "utf8");
const block = css
  .slice(css.indexOf("/* Tab glow:"))
  .replace(/\/\*[\s\S]*?\*\//g, "");

/** Property of every declaration in the block. */
const properties = [
  ...block.matchAll(/([a-z-]+)\s*:\s*[^;{}]+;/g),
].map((match) => match[1]);

/** What the glow may set: painting of the tile, and the attributes of its rule. */
const PAINT = new Set([
  "content",
  "position",
  "inset",
  "border-radius",
  "pointer-events",
  "opacity",
  "background",
  "box-shadow",
  "border-color",
  "animation",
  "animation-play-state",
  "transition",
  "transition-duration",
  "syntax",
  "inherits",
  "initial-value",
  "--micah-glow",
  "--micah-glow-lime",
  "--micah-breath",
  // The dot of the wait (card 5), on the tile's corner: out of the flow
  // (`position: absolute`), so it moves no row — these place and size it,
  // keep it above the icon, and name the color of the wait. The done glow's
  // orange is named by the tile's own tom (H9).
  "--micah-glow-wait",
  "--micah-glow-orange",
  "top",
  "right",
  "z-index",
  "width",
  "height",
]);

const keyframes = (name: string): string => {
  const at = block.indexOf(`@keyframes ${name} {`);
  expect(at, name).toBeGreaterThan(-1);
  return block.slice(at, block.indexOf("\n}", at));
};
const declarationsIn = (text: string): string[] =>
  [...text.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)].map(
    (match) => `${match[1]}: ${match[2].replace(/\s+/g, " ")}`,
  );

const hueOf = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const delta = max - min;
  const hue =
    max === r
      ? ((g - b) / delta) % 6
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
};

describe("the glow of a tab's icon is paint only", () => {
  it("sets no property that could move a row", () => {
    expect(properties.length).toBeGreaterThan(25);
    const offenders = properties.filter((property) => !PAINT.has(property));
    expect(offenders).toEqual([]);
  });

  it("the glow layer is out of the flow: absolute, covering the tile", () => {
    const tile = block.slice(
      block.indexOf('[data-tab-icon-tile]::after {'),
      block.indexOf('[data-tab-icon-tile][data-micah-glow]::after {'),
    );
    const declarations = declarationsIn(tile);
    expect(declarations).toContain("position: absolute");
    expect(declarations).toContain("inset: 0");
    expect(declarations).toContain("pointer-events: none");
    expect(declarations).toContain("border-radius: inherit");
  });

  it("three shadows, and the breathing moves no paint: it is a number the opacity is made of", () => {
    const tile = block.slice(
      block.indexOf('[data-tab-icon-tile]::after {'),
      block.indexOf('[data-tab-icon-tile][data-micah-glow]::after {'),
    );
    const shadows = /box-shadow:\s*([^;]+);/.exec(tile)?.[1] ?? "";
    expect(shadows.match(/0 0 \d+px \d+px/g)).toHaveLength(3);
    const moved = declarationsIn(keyframes("micah-tab-breathe")).filter(
      (declaration) => !declaration.startsWith("--micah-breath:"),
    );
    expect(moved).toEqual([]);
    expect(block).toContain("opacity: calc(var(--micah-glow) * var(--micah-breath))");
  });

  it("nothing in the block depends on the order of an animation shorthand", () => {
    const shorthands = declarationsIn(block).filter((declaration) =>
      declaration.startsWith("animation:"),
    );
    expect(shorthands).toEqual([
      "animation: micah-tab-breathe 2.4s ease-in-out infinite paused",
      "animation: none",
    ]);
    expect(block).not.toContain("animation-composition");
  });

  it("breathes in about two seconds, eases both ways, comes in fast and goes out slowly", () => {
    expect(block).toMatch(/micah-tab-breathe 2\.4s ease-in-out infinite/);
    expect(block).toMatch(/--micah-glow 700ms/);
    const lit = block.slice(
      block.indexOf("[data-tab-icon-tile][data-micah-glow] {"),
    );
    expect(declarationsIn(lit)).toContain("transition-duration: 400ms");
    expect(declarationsIn(block)).toContain("animation-play-state: running");
  });

  it("lime green of the family asked for", () => {
    const lime = /--micah-glow-lime:\s*(#[0-9a-f]{6})/i.exec(block)?.[1];
    expect(lime).toBeDefined();
    // #a3e635 is 82 degrees, #ccff00 is 72.
    const hue = hueOf(lime ?? "");
    expect(hue).toBeGreaterThanOrEqual(72);
    expect(hue).toBeLessThanOrEqual(82);
  });

  it("reduced motion keeps the glow still", () => {
    const reduced = block.slice(block.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(declarationsIn(reduced)).toContain("animation: none");
    expect(declarationsIn(reduced)).toContain("--micah-breath: 1");
  });

  it("H9: the done glow is lit like the wait's, stands still, and its border is the orange itself", () => {
    const done = block.slice(
      block.indexOf("[data-tab-icon-tile][data-micah-glow-done] {"),
      block.indexOf("[data-tab-icon-tile][data-micah-glow-done]::after {"),
    );
    expect(declarationsIn(done)).toContain("--micah-glow: 1");
    // The border is the orange itself — no 55% mix: the pale mix was what
    // made the delivery near-invisible in the light theme.
    expect(declarationsIn(done)).toContain(
      "border-color: var(--micah-glow-orange, #fb923c)",
    );
    const after = block.slice(
      block.indexOf("[data-tab-icon-tile][data-micah-glow-done]::after {"),
      block.indexOf('[data-tab-icon-tile][data-tom="light"]'),
    );
    expect(declarationsIn(after)).toContain("animation-play-state: paused");
    expect(declarationsIn(after)).toContain(
      "opacity: calc(var(--micah-glow) * 0.85)",
    );
  });

  it("H9: the orange of the done glow is the tile's own tom, 3:1 in both", () => {
    const light = declarationsIn(
      block.slice(
        block.indexOf('[data-tab-icon-tile][data-tom="light"]'),
        block.indexOf('[data-tab-icon-tile][data-tom="dark"]'),
      ),
    );
    expect(light).toContain("--micah-glow-orange: var(--color-orange-600)");
    const dark = declarationsIn(
      block.slice(
        block.indexOf('[data-tab-icon-tile][data-tom="dark"]'),
        block.indexOf("[data-tab-icon-tile][data-micah-glow-wait] {"),
      ),
    );
    expect(dark).toContain("--micah-glow-orange: #fb923c");
  });
});
