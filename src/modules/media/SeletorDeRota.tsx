import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
} from "@/components/ui/context-menu";
import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Rota } from "./lib/edicao";

const ROTAS: { rota: Rota; rotulo: string; espera?: string }[] = [
  {
    rota: "local-h3",
    rotulo: "Local · MiniMax H3",
    espera: "Aguardando os testes T16 a T21",
  },
  { rota: "nuvem-kling", rotulo: "Nuvem · Kling" },
];

const BOTAO =
  "rounded-lg border border-border/60 bg-foreground/[0.03] px-3 py-1.5 text-[12px] whitespace-nowrap";

type Props = {
  rota: Rota;
  travado: boolean;
  onEscolher: (rota: Rota) => void;
};

/** Where the project is generated. A route on hold still shows as chosen. */
export function SeletorDeRota({ rota, travado, onEscolher }: Props) {
  return (
    <>
      <ContextMenuLabel className="pt-2 pb-1.5">Rota</ContextMenuLabel>
      <div className="flex items-center gap-1.5 px-1.5">
        <ContextMenuRadioGroup
          aria-label="Rota"
          value={rota}
          onValueChange={(v) => onEscolher(v as Rota)}
          className="flex gap-1.5"
        >
          {ROTAS.map(({ rota: valor, rotulo, espera }) => (
            <ContextMenuRadioItem
              key={valor}
              value={valor}
              disabled={travado || espera !== undefined}
              aria-label={espera ? `${rotulo}: ${espera}` : rotulo}
              className={`${BOTAO} pr-8 data-[state=checked]:border-primary data-[state=checked]:bg-primary/10`}
            >
              {rotulo}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
        <ContextMenuItem
          disabled
          aria-label="Outro provedor: ainda não disponível nesta versão"
          className={`${BOTAO} px-2`}
        >
          <HugeiconsIcon icon={PlusSignIcon} strokeWidth={1.75} />
        </ContextMenuItem>
      </div>
      {ROTAS.map(
        ({ rota: valor, rotulo, espera }) =>
          espera && (
            <p
              key={valor}
              className="px-3 pt-1.5 pb-1 text-[11px] text-muted-foreground"
            >
              {rotulo}: {espera}
            </p>
          ),
      )}
    </>
  );
}
