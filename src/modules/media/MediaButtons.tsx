import { type MediaTipo, TITULO_DA_ABA } from "@/modules/media/lib/edicao";
import {
  Film01Icon,
  Image01Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

const BOTOES = [
  { tipo: "video", icon: Film01Icon },
  { tipo: "imagem", icon: Image01Icon },
] as const;

/** Sits between the tab search and the list, outside the part that scrolls. */
export function MediaButtons({ onNew }: { onNew: (tipo: MediaTipo) => void }) {
  return (
    <div data-micah-media-buttons="" className="shrink-0 px-2 pt-2">
      <div className="overflow-hidden rounded-lg border border-border/60 bg-foreground/[0.03]">
        {BOTOES.map(({ tipo, icon }) => (
          <button
            key={tipo}
            type="button"
            title={`Novo projeto: ${TITULO_DA_ABA[tipo]}`}
            onClick={() => onNew(tipo)}
            className="flex h-9 w-full cursor-pointer items-center gap-2.5 px-2.5 text-left text-[12px] text-foreground outline-none transition-colors duration-[var(--dur-base)] hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset [&+button]:border-t [&+button]:border-border/60"
          >
            <HugeiconsIcon
              icon={icon}
              size={16}
              strokeWidth={1.75}
              className="shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">
              {TITULO_DA_ABA[tipo]}
            </span>
            <HugeiconsIcon
              icon={PlusSignIcon}
              size={14}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
          </button>
        ))}
      </div>
      <hr className="mx-2 mt-2 h-px border-0 bg-border" />
    </div>
  );
}
