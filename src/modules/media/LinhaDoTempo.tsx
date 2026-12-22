import { Upload01Icon } from "@hugeicons/core-free-icons";
import { Faixa, FaixaVazia } from "./Faixa";

/** With no media there is no duration: the ruler shows its starting scale. */
const SEGUNDOS = [0, 4, 8, 12, 16, 20, 24];

export function LinhaDoTempo() {
  return (
    <Faixa
      titulo="Linha do tempo"
      adicionar="Adicionar mídia"
      icone={Upload01Icon}
    >
      <div className="relative px-2">
        <div
          aria-hidden
          data-micah-regua=""
          className="flex justify-between text-[11px] text-muted-foreground tabular-nums"
        >
          {SEGUNDOS.map((s) => (
            <span key={s} className="flex w-0 flex-col items-center gap-1">
              {s}s
              <i className="h-2 w-px bg-foreground/40" />
            </span>
          ))}
        </div>
        <div
          aria-hidden
          className="mb-3 h-1 border-b border-border bg-[repeating-linear-gradient(to_right,var(--border)_0_1px,transparent_1px_calc(100%/24))]"
        />
        <div
          aria-hidden
          data-micah-cursor=""
          className="absolute top-[18px] bottom-0 left-2 w-px bg-primary"
        >
          <i className="absolute top-0 left-1/2 size-0 -translate-x-1/2 border-x-[5px] border-t-[7px] border-x-transparent border-t-primary" />
        </div>
        <FaixaVazia>As mídias do projeto aparecem aqui</FaixaVazia>
      </div>
    </Faixa>
  );
}
