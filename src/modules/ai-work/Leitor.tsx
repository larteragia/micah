import { cn } from "@/lib/utils";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import {
  type ReactNode,
  type Ref,
  type UIEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { FOCO, type Palette } from "./lib/palette";
import type { Leitura } from "./lib/leitura";
import { maskSecrets } from "./lib/titles";
import type { TaskOutput } from "./lib/workers";

/**
 * The reading pane: covers the whole panel, scrolls on its own, takes the
 * focus and gives it back to what opened it.
 */
export function Leitor({
  titulo,
  selo,
  onClose,
  inert = false,
  bodyRef,
  onBodyScroll,
  palette,
  className,
  children,
  ...marcas
}: {
  titulo: string;
  selo?: ReactNode;
  onClose: () => void;
  inert?: boolean;
  bodyRef?: Ref<HTMLDivElement>;
  onBodyScroll?: (e: UIEvent<HTMLDivElement>) => void;
  palette: Palette;
  className?: string;
  children: ReactNode;
} & { [marca: `data-${string}`]: string | undefined }) {
  const raiz = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const antes = document.activeElement;
    const painel = raiz.current?.parentElement;
    raiz.current
      ?.querySelector<HTMLElement>("[data-ai-work-leitor-corpo]")
      ?.focus({ preventScroll: true });
    return () => {
      // The focus already went elsewhere (a tab switch gives it to the
      // terminal): it stays there.
      const agora = document.activeElement;
      if (agora !== null && agora !== document.body) return;
      // The row that opened it may be gone, moved to another box meanwhile.
      const volta =
        antes instanceof HTMLElement &&
        antes !== document.body &&
        antes.isConnected
          ? antes
          : [
              ...(painel?.querySelectorAll<HTMLElement>(
                "[data-ai-work-scroll], [data-ai-work-leitor-corpo]",
              ) ?? []),
            ].pop();
      volta?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside
      {...marcas}
      ref={raiz}
      role="dialog"
      aria-label={titulo}
      inert={inert}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Escape") return;
        e.preventDefault();
        onClose();
      }}
      className={cn(
        "absolute inset-0 flex flex-col overflow-hidden bg-card",
        className,
      )}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3">
        {selo}
        <h2
          title={titulo}
          className="min-w-0 flex-1 truncate text-[11px] font-semibold text-foreground"
        >
          {titulo}
        </h2>
        <button
          type="button"
          aria-label="Fechar a visualização"
          onClick={onClose}
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
            FOCO,
          )}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={13} />
        </button>
      </div>
      <div
        ref={bodyRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroller takes the focus to scroll by keyboard
        tabIndex={0}
        data-ai-work-leitor-corpo=""
        onScroll={onBodyScroll}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto px-1.5 py-1",
          FOCO,
          "cursor-auto",
          palette.inset,
        )}
      >
        {children}
      </div>
    </aside>
  );
}

/** The blocks of a reading, whole: nothing cut, long lines wrap. */
export function Blocos({
  leitura,
  palette,
}: {
  leitura: Leitura;
  palette: Palette;
}) {
  return leitura.blocos.map(({ rotulo, texto }) => (
    <section key={rotulo} data-ai-work-bloco={rotulo} className="px-1.5 py-1.5">
      <h3 className={cn("text-[11px] font-semibold", palette.meta)}>
        {rotulo}
      </h3>
      <pre className="mt-1 select-text whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
        {texto}
      </pre>
    </section>
  ));
}

/** What a background command printed, read whole from its file while it is open. */
export function SaidaDaTarefa({
  path,
  clock,
  palette,
}: {
  path: string;
  /** The panel's tick: the file is read again on each. */
  clock: number;
  palette: Palette;
}) {
  const [texto, setTexto] = useState("Lendo a saída…");
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tick of the clock reads the file again
  useEffect(() => {
    let vivo = true;
    invoke<TaskOutput | null>("claude_task_output", { path, whole: true })
      .then((lida) => {
        if (!vivo) return;
        const corpo = maskSecrets(lida?.tail ?? "") || "Nada impresso ainda.";
        setTexto(
          lida?.clipped
            ? `Saída com mais de 1 MB, este é o fim dela. Arquivo: ${path}\n\n${corpo}`
            : corpo,
        );
      })
      .catch(() => {
        if (vivo) setTexto(`Não consegui ler ${path}.`);
      });
    return () => {
      vivo = false;
    };
  }, [path, clock]);
  return (
    <Blocos
      leitura={{ titulo: "", blocos: [{ rotulo: "Saída do comando", texto }] }}
      palette={palette}
    />
  );
}
