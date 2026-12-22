import type { ComponentProps } from "react";
import { lazy, Suspense } from "react";
import type { MediaStack as MediaStackType } from "./MediaStack";

const MediaStackInner = lazy(() =>
  import("./MediaStack").then((m) => ({ default: m.MediaStack })),
);

type Props = ComponentProps<typeof MediaStackType>;

/** The Studio is only downloaded once a media tab is open. */
export function MediaStack(props: Props) {
  if (!props.tabs.some((t) => t.kind === "media" && !t.cold)) return null;
  return (
    <Suspense fallback={null}>
      <MediaStackInner {...props} />
    </Suspense>
  );
}
