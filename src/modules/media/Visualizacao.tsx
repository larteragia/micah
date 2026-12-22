import { cn } from "@/lib/utils";
import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Orientacao } from "./lib/edicao";
import { Monitor } from "./Monitor";

const SETAS = [
  {
    rotulo: "Imagem anterior",
    icone: ArrowLeft01Icon,
    lado: "right-full mr-0.5 @lg:mr-8",
  },
  {
    rotulo: "Próxima imagem",
    icone: ArrowRight01Icon,
    lado: "left-full ml-0.5 @lg:ml-8",
  },
];

/** One image at a time, with its place in the carousel underneath. */
export function Visualizacao({ orientacao }: { orientacao: Orientacao }) {
  return (
    <>
      {/* The side room is where the arrows stand, next to the image. */}
      <div className="flex min-h-32 flex-1 px-8 @lg:px-20">
        <Monitor orientacao={orientacao} vazio="Nenhuma imagem no projeto">
          {SETAS.map(({ rotulo, icone, lado }) => (
            <button
              key={rotulo}
              type="button"
              disabled
              aria-label={rotulo}
              title={`${rotulo}: nenhuma imagem para mostrar`}
              className={cn(
                "absolute top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-foreground/[0.06] text-primary opacity-60 @lg:size-10",
                lado,
              )}
            >
              <HugeiconsIcon icon={icone} size={20} strokeWidth={1.75} />
            </button>
          ))}
        </Monitor>
      </div>
      <p
        data-micah-posicao=""
        className="shrink-0 border-b border-border py-2.5 text-center text-[13px] tabular-nums"
      >
        0 de 0
      </p>
    </>
  );
}
