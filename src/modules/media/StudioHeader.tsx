import { cn } from "@/lib/utils";
import type { MediaTab } from "@/modules/tabs";
import {
  Film01Icon,
  Layers01Icon,
  RectangularIcon,
  SmartPhone01Icon,
  SquareIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useState } from "react";
import {
  type EdicaoPatch,
  type MediaTipo,
  normalizarNome,
  ORIENTACOES,
  type Orientacao,
} from "./lib/edicao";
import type { EstadoDoProjeto } from "./lib/projetos";
import { MenuDoProjeto } from "./MenuDoProjeto";

const ICONE: Record<MediaTipo, IconSvgElement> = {
  video: Film01Icon,
  imagem: Layers01Icon,
};

const ROTULO: Record<Orientacao, { texto: string; icone: IconSvgElement }> = {
  "16:9": { texto: "Horizontal 16:9", icone: RectangularIcon },
  "9:16": { texto: "Vertical 9:16", icone: SmartPhone01Icon },
  "4:5": { texto: "Retrato 4:5", icone: SmartPhone01Icon },
  "1:1": { texto: "Quadrado 1:1", icone: SquareIcon },
};

type Props = {
  aba: MediaTab;
  estado: EstadoDoProjeto;
  visivel: boolean;
  onAlterar: (patch: EdicaoPatch) => void;
};

export function StudioHeader({ aba, estado, visivel, onAlterar }: Props) {
  const [rascunho, setRascunho] = useState<string | null>(null);
  // The file on disk is unreadable: nothing here could be saved.
  const travado = estado.erro?.kind === "corrupt";
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-2 py-2 @sm:gap-y-2 @sm:px-4 @sm:py-3">
      <MenuDoProjeto
        estado={estado}
        travado={travado}
        visivel={visivel}
        editando={rascunho !== null}
        onRenomear={() => setRascunho(aba.nome)}
        onAlterar={onAlterar}
      >
        <HugeiconsIcon
          icon={ICONE[aba.tipo]}
          size={24}
          strokeWidth={1.5}
          className="shrink-0"
        />
        <NomeDoProjeto
          nome={aba.nome}
          travado={travado}
          rascunho={rascunho}
          onRascunho={setRascunho}
          onRenomear={(nome) => onAlterar({ nome })}
        />
      </MenuDoProjeto>
      <fieldset
        className="flex shrink-0 gap-2"
        aria-label={aba.tipo === "video" ? "Orientação" : "Formato"}
      >
        {ORIENTACOES[aba.tipo].map((orientacao) => {
          const rotulo = ROTULO[orientacao];
          const ativa = orientacao === aba.orientacao;
          return (
            <button
              key={orientacao}
              type="button"
              title={rotulo.texto}
              aria-label={rotulo.texto}
              aria-pressed={ativa}
              disabled={travado}
              onClick={() => onAlterar({ orientacao })}
              className={cn(
                "flex h-7 items-center justify-center gap-2.5 rounded-lg border px-3 text-[13px] outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 @sm:h-[34px] @3xl:w-44",
                ativa
                  ? "border-primary bg-primary/10"
                  : "border-border/60 bg-foreground/[0.03] hover:bg-foreground/[0.06]",
              )}
            >
              <HugeiconsIcon icon={rotulo.icone} size={18} strokeWidth={1.5} />
              <span className="hidden whitespace-nowrap @xl:inline">
                {rotulo.texto}
              </span>
            </button>
          );
        })}
      </fieldset>
    </header>
  );
}

const CAIXA_DO_NOME =
  "min-w-0 rounded-md border px-1.5 py-0.5 text-[16px] font-semibold outline-none";

function NomeDoProjeto({
  nome,
  travado,
  rascunho,
  onRascunho: setRascunho,
  onRenomear,
}: {
  nome: string;
  travado: boolean;
  /** What is being typed; null while the name is only shown. */
  rascunho: string | null;
  onRascunho: (rascunho: string | null) => void;
  onRenomear: (nome: string) => void;
}) {
  if (rascunho === null)
    return (
      <button
        type="button"
        title={`${nome} (clique para renomear, botão direito para o menu)`}
        disabled={travado}
        onClick={() => setRascunho(nome)}
        className={cn(
          CAIXA_DO_NOME,
          "truncate border-transparent text-left transition-colors focus-visible:ring-2 focus-visible:ring-primary/40 enabled:cursor-text enabled:hover:bg-foreground/[0.06]",
        )}
      >
        {nome}
      </button>
    );

  const gravar = () => {
    const novo = normalizarNome(rascunho);
    if (novo && novo !== nome) onRenomear(novo);
    setRascunho(null);
  };
  return (
    <input
      // Opened by a click on the name: the caret belongs here.
      ref={(el) => el?.focus()}
      aria-label="Nome do projeto"
      value={rascunho}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setRascunho(e.target.value)}
      onBlur={gravar}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") gravar();
        else if (e.key === "Escape") setRascunho(null);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className={cn(
        CAIXA_DO_NOME,
        "w-full border-primary/70 bg-foreground/[0.04]",
      )}
    />
  );
}
