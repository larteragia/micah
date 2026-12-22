import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { copyToClipboard } from "@/modules/explorer/lib/contextActions";
import { useGlobalShortcuts } from "@/modules/shortcuts";
import { type ReactNode, useRef } from "react";
import { type EdicaoPatch, ROTA_PADRAO } from "./lib/edicao";
import type { EstadoDoProjeto } from "./lib/projetos";
import { SeletorDeRota } from "./SeletorDeRota";

type Props = {
  estado: EstadoDoProjeto;
  travado: boolean;
  visivel: boolean;
  /** The name is open for typing: the right click is the text field's. */
  editando: boolean;
  onRenomear: () => void;
  onAlterar: (patch: EdicaoPatch) => void;
  children: ReactNode;
};

/** Right click on the project name, or the `media.menu` shortcut. */
export function MenuDoProjeto({
  estado: { projeto, pendente },
  travado,
  visivel,
  editando,
  onRenomear,
  onAlterar,
  children,
}: Props) {
  const ancora = useRef<HTMLDivElement>(null);
  const vaiRenomear = useRef(false);

  useGlobalShortcuts(
    {
      "media.menu": () => {
        const caixa = ancora.current?.getBoundingClientRect();
        if (!caixa) return;
        const { left: clientX, bottom: clientY } = caixa;
        ancora.current?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, clientX, clientY }),
        );
      },
    },
    { isDisabled: () => !visivel },
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger
        ref={ancora}
        disabled={editando}
        // Undoes the trigger's select-none, which WebKit hands to the input.
        className="flex min-w-0 flex-1 basis-32 items-center gap-3 select-auto"
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(e) => {
          if (!vaiRenomear.current) return;
          vaiRenomear.current = false;
          e.preventDefault();
          onRenomear();
        }}
      >
        <ContextMenuItem
          disabled={travado}
          onSelect={() => {
            vaiRenomear.current = true;
          }}
        >
          Renomear
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!projeto}
          onSelect={() => projeto && void copyToClipboard(projeto.absolute)}
        >
          Copiar caminho
        </ContextMenuItem>
        <ContextMenuSeparator />
        <SeletorDeRota
          rota={pendente.rota ?? projeto?.edicao.rota ?? ROTA_PADRAO}
          travado={travado}
          onEscolher={(rota) => onAlterar({ rota })}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
