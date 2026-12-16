import { useEffect, useId, useState } from "react";

const SIZES = [48, 32, 24, 18, 14, 11];
const PANGRAM = "Aa Bb Cc — Sphinx of black quartz, judge my vow. 0123456789";

type Props = { url: string; name: string };

/**
 * A font file's "preview" is the font itself. Mounted through the CSS Font
 * Loading API rather than an injected `@font-face` rule — same result, no
 * stylesheet string to build — under a family name scoped to this pane, so two
 * open fonts never fight over one name.
 */
export function FontSpecimen({ url, name }: Props) {
  const family = `micah-specimen-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let face: FontFace | null = null;
    let cancelled = false;
    void (async () => {
      try {
        face = new FontFace(family, `url("${url}")`);
        await face.load();
        if (cancelled) return;
        document.fonts.add(face);
        setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      if (face) document.fonts.delete(face);
    };
  }, [family, url]);

  // A face the engine cannot parse (a bitmap .fon, a broken download) is not an
  // error screen: the caller's "Bytes" button is one click away.
  if (state === "failed") {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
        This font file did not load as a face — open it as bytes.
      </div>
    );
  }

  return (
    <div className="flex h-full w-full min-h-0 flex-col gap-4 overflow-auto p-6">
      <div className="text-xs text-muted-foreground">{name}</div>
      {SIZES.map((size) => (
        <div key={size} className="flex flex-col gap-1">
          <div className="text-[10px] text-muted-foreground/60">{size}px</div>
          <div
            className="break-words text-foreground"
            style={{ fontFamily: `"${family}", sans-serif`, fontSize: size }}
          >
            {PANGRAM}
          </div>
        </div>
      ))}
    </div>
  );
}
