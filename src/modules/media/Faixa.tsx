import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ReactNode } from "react";

type Props = {
  titulo: string;
  adicionar: string;
  icone: IconSvgElement;
  children: ReactNode;
};

/** The strip under the monitor: title, add button and what it holds. */
export function Faixa({ titulo, adicionar, icone, children }: Props) {
  return (
    <section aria-label={titulo} className="shrink-0 pt-3 pb-2">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold">{titulo}</h2>
        <button
          type="button"
          disabled
          title={`${adicionar}: ainda não disponível nesta versão`}
          className="flex h-8 items-center gap-2 rounded-lg border border-border px-3 text-[13px] opacity-60"
        >
          <HugeiconsIcon icon={icone} size={16} strokeWidth={1.75} />
          {adicionar}
        </button>
      </div>
      {children}
    </section>
  );
}

export function FaixaVazia({ children }: { children: string }) {
  return (
    <div className="mb-1 flex h-24 items-center justify-center rounded-lg border border-dashed border-border px-3 text-center text-[12px] text-muted-foreground">
      {children}
    </div>
  );
}
