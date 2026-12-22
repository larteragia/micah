import { readFileSync } from "node:fs";
import bundled from "@iconify-json/catppuccin/icons.json";
import { describe, expect, it } from "vitest";
import * as fileIcons from "./fileIcons";
import * as folderIcons from "./folderIcons";
import { fileIconUrl, folderIconUrl } from "./iconResolver";
import { keepReachableIcons } from "./reachableIcons";

// Read from disk: an import would already come through the build plugin.
const full = JSON.parse(
  readFileSync("node_modules/@iconify-json/catppuccin/icons.json", "utf8"),
) as typeof bundled;
const icons = full.icons as Record<string, { body: string }>;

const pairs = (map: object) => Object.entries(map) as [string, string][];
const urlOf = (slug: string) => encodeURIComponent(icons[slug].body);

describe("icons left out of the bundle", () => {
  it("is what the bundle really gets, and it is smaller", () => {
    expect(bundled).toEqual(keepReachableIcons(full));
    const kept = Object.keys(bundled.icons).length;
    expect(kept).toBeGreaterThan(500);
    expect(kept).toBeLessThan(Object.keys(icons).length);
  });

  it("every mapped file name still gets its own icon", () => {
    for (const [name, icon] of pairs(fileIcons.fileNames)) {
      const slug = icon.replace(/_/g, "-");
      if (icons[slug] && name === name.toLowerCase())
        expect(fileIconUrl(name), name).toContain(urlOf(slug));
    }
    for (const [ext, icon] of pairs(fileIcons.fileExtensions)) {
      const slug = icon.replace(/_/g, "-");
      if (icons[slug] && ext === ext.toLowerCase())
        expect(fileIconUrl(`zz-prova.${ext}`), ext).toContain(urlOf(slug));
    }
  });

  // No extension depends on this map alone today; its icons stay for when one does.
  it("keeps every icon a language maps to", () => {
    const kept = keepReachableIcons(full).icons as typeof icons;
    const slugs = pairs(fileIcons.languageIds)
      .map(([, icon]) => icon.replace(/_/g, "-"))
      .filter((slug) => icons[slug]);
    expect(slugs.length).toBeGreaterThan(50);
    for (const slug of slugs) expect(kept[slug], slug).toEqual(icons[slug]);
  });

  it("every mapped folder still gets its own icon, open and closed", () => {
    for (const [name, icon] of pairs(folderIcons.folderNames)) {
      const slug = icon.replace(/_/g, "-");
      for (const [aberta, alvo] of [
        [false, slug],
        [true, `${slug}-open`],
      ] as const)
        if (icons[alvo] && name === name.toLowerCase())
          expect(folderIconUrl(name, aberta), name).toContain(urlOf(alvo));
    }
    expect(folderIconUrl("sem-mapa", false)).toContain(urlOf("folder"));
    expect(folderIconUrl("sem-mapa", true)).toContain(urlOf("folder-open"));
    expect(fileIconUrl("sem-mapa")).toContain(urlOf("file"));
  });
});
