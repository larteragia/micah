/**
 * How the editor shows a file whose bytes are not text.
 *
 * "hex" is not a failure branch — it is the floor. Every byte of every file is
 * viewable, so no file is ever answered with "preview not supported"; the named
 * kinds above it are just the cases where we can do better than bytes.
 */
export type PreviewKind = "image" | "video" | "audio" | "pdf" | "font" | "hex";

const BY_EXT: Record<string, PreviewKind> = {};
const put = (kind: PreviewKind, exts: string[]) => {
  for (const e of exts) BY_EXT[e] = kind;
};

// Only what a WebView can actually paint/play. A codec the engine refuses is
// worse than hex: it renders as a broken box with nothing to read.
put("image", [
  "png",
  "apng",
  "jpg",
  "jpeg",
  "jfif",
  "pjpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "dib",
  "ico",
  "cur",
  "svg",
  "svgz",
]);
put("video", ["mp4", "m4v", "webm", "ogv", "mov", "mkv"]);
put("audio", [
  "mp3",
  "wav",
  "flac",
  "aac",
  "m4a",
  "oga",
  "ogg",
  "opus",
  "weba",
  "aiff",
  "aif",
]);
put("pdf", ["pdf"]);
put("font", ["ttf", "otf", "woff", "woff2"]);

export function previewKind(path: string): PreviewKind {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  // A dot at index 0 is a leading-dot name (".gitignore"), not an extension.
  if (dot <= 0) return "hex";
  return BY_EXT[name.slice(dot + 1).toLowerCase()] ?? "hex";
}
