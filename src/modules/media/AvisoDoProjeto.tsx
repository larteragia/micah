import type { EstadoDoProjeto } from "./lib/projetos";
import { mensagemDoErro } from "./lib/tela";

type Props = { estado: EstadoDoProjeto; onTentar: () => void };

/** Says why the project is not on disk, or that the disk version won. */
export function AvisoDoProjeto({ estado, onTentar }: Props) {
  const { erro, recarregado, ocupado } = estado;
  if (!erro && !recarregado) return null;
  return (
    <div
      role="status"
      className="mx-2 mb-2 @sm:mx-4 @sm:mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-foreground/[0.04] px-3 py-2 text-[12px]"
    >
      <span className="min-w-0 flex-1 basis-40 break-words">
        {erro
          ? mensagemDoErro(erro)
          : "O projeto mudou em outra janela ou máquina. A versão mais nova foi carregada."}
      </span>
      {erro && (
        <button
          type="button"
          disabled={ocupado}
          onClick={onTentar}
          className="shrink-0 rounded-md border border-border px-2.5 py-1 font-medium outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50"
        >
          Tentar de novo
        </button>
      )}
    </div>
  );
}
