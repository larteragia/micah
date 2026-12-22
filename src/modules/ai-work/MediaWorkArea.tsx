import { cn } from "@/lib/utils";
import type { MediaTab } from "@/modules/tabs";
import { useTheme } from "@/modules/theme";
import { Section } from "./AiWorkArea";
import { paletteFor } from "./lib/palette";

/**
 * AI at Work while a media tab is active: the project of that tab, and no
 * session of any terminal. Nothing records jobs of a project yet, so the two
 * zones are empty and there is no model, hash or live sign to show. The
 * header and "Sendo feito agora" keep the heights they have in AiWorkArea.
 */
export function MediaWorkArea({ aba }: { aba: MediaTab }) {
  const { resolvedMode, activeTheme } = useTheme();
  const palette = paletteFor(activeTheme, resolvedMode);
  return (
    <section
      aria-label="AI at Work"
      data-ai-work-media={aba.id}
      className={cn(
        "flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2",
        palette.surface,
      )}
    >
      <header
        data-ai-work-header=""
        className="-mt-2 flex h-[200px] shrink-0 flex-col gap-0.5 px-1 pb-1 pt-2"
      >
        <h1 className="flex h-8 shrink-0 items-center text-[13px] font-semibold text-foreground">
          AI at Work
        </h1>
        <p
          data-ai-work-project=""
          title={aba.nome}
          className="shrink-0 truncate rounded-xl border border-border bg-card px-3 py-2 text-[13px] font-medium text-foreground"
        >
          {aba.nome}
        </p>
      </header>
      <Section
        title="Sendo feito agora"
        name="agora"
        palette={palette}
        zone="now"
        className="h-[300px] shrink-0"
      >
        <p className={cn("px-2 py-1.5 text-[11px]", palette.meta)}>
          Nada em andamento
        </p>
      </Section>
      <Section
        title="Feito"
        palette={palette}
        zone="done"
        sectionKey="feito"
        className="min-h-[88px] flex-1"
      >
        {null}
      </Section>
    </section>
  );
}
