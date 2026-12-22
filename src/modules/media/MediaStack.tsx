import { cn } from "@/lib/utils";
import type { MediaTab, Tab, TabPatch } from "@/modules/tabs";
import { AvisoDoProjeto } from "./AvisoDoProjeto";
import { CampoComunicacao } from "./CampoComunicacao";
import { LinhaDoTempo } from "./LinhaDoTempo";
import { alterarProjeto, tentarDeNovo, useProjeto } from "./lib/projetos";
import { Monitor } from "./Monitor";
import { Sequencia } from "./Sequencia";
import { StudioHeader } from "./StudioHeader";
import { Transporte } from "./Transporte";
import { Visualizacao } from "./Visualizacao";

type AtualizarAba = (id: number, patch: TabPatch) => void;

type Props = {
  tabs: Tab[];
  activeId: number;
  onUpdateTab: AtualizarAba;
};

export function MediaStack({ tabs, activeId, onUpdateTab }: Props) {
  const abas = tabs.filter((t): t is MediaTab => t.kind === "media" && !t.cold);
  return (
    <div className="relative h-full w-full">
      {abas.map((aba) => {
        const visivel = aba.id === activeId;
        return (
          <div
            key={aba.id}
            className={cn(
              "absolute inset-0",
              !visivel && "invisible pointer-events-none",
            )}
            aria-hidden={!visivel}
          >
            <Studio aba={aba} visivel={visivel} onUpdateTab={onUpdateTab} />
          </div>
        );
      })}
    </div>
  );
}

function Studio({
  aba,
  visivel,
  onUpdateTab,
}: {
  aba: MediaTab;
  visivel: boolean;
  onUpdateTab: AtualizarAba;
}) {
  const estado = useProjeto(aba.id);
  return (
    <section
      data-micah-studio={aba.tipo}
      aria-label={`${aba.title}: ${aba.nome}`}
      className="@container flex h-full flex-col bg-studio-surface text-foreground"
    >
      <StudioHeader
        aba={aba}
        estado={estado}
        visivel={visivel}
        onAlterar={(patch) => void alterarProjeto(aba.id, patch, onUpdateTab)}
      />
      <AvisoDoProjeto
        estado={estado}
        onTentar={() => void tentarDeNovo(aba, onUpdateTab)}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-2 @sm:px-4">
        {aba.tipo === "video" ? (
          <>
            <Monitor
              orientacao={aba.orientacao}
              vazio="Nenhuma mídia no projeto"
            />
            <Transporte />
            <LinhaDoTempo />
          </>
        ) : (
          <>
            <Visualizacao orientacao={aba.orientacao} />
            <Sequencia />
          </>
        )}
      </div>
      <CampoComunicacao />
    </section>
  );
}
