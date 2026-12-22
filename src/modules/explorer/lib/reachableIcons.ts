import * as fileIcons from "./fileIcons.ts";
import * as folderIcons from "./folderIcons.ts";

type IconSet = {
  icons: Record<string, { body: string }>;
  aliases?: Record<string, { parent: string }>;
};

/**
 * Drops the icons no file or folder name maps to. Runs at build time, over the
 * Catppuccin set, with the same lookups iconResolver does at run time.
 */
export function keepReachableIcons<T extends IconSet>(set: T): T {
  const namesIn = (map: object) => Object.values(map) as string[];
  const slugs = new Set(["file", "folder", "folder-open"]);
  for (const map of [
    fileIcons.fileNames,
    fileIcons.fileExtensions,
    fileIcons.languageIds,
  ])
    for (const name of namesIn(map)) slugs.add(name.replace(/_/g, "-"));
  for (const name of namesIn(folderIcons.folderNames)) {
    const slug = name.replace(/_/g, "-");
    slugs.add(slug).add(`${slug}-open`);
  }
  for (const [alias, { parent }] of Object.entries(set.aliases ?? {}))
    if (slugs.has(alias)) slugs.add(parent);
  const icons = Object.fromEntries(
    Object.entries(set.icons).filter(([slug]) => slugs.has(slug)),
  );
  return { ...set, icons };
}
