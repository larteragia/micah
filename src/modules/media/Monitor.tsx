import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Orientacao } from "./lib/edicao";
import { encaixar, proporcao } from "./lib/tela";

/** Follows the size of an element, from before the first paint. */
function useTamanho() {
  const ref = useRef<HTMLDivElement>(null);
  const [tamanho, setTamanho] = useState({ largura: 0, altura: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const medir = () =>
      setTamanho({ largura: el.clientWidth, altura: el.clientHeight });
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    return () => observador.disconnect();
  }, []);
  return [ref, tamanho] as const;
}

type Props = {
  orientacao: Orientacao;
  /** What it says while there is nothing to show. */
  vazio: string;
  /** Controls placed against the edges of the box. */
  children?: ReactNode;
};

export function Monitor({ orientacao, vazio, children }: Props) {
  const [ref, espaco] = useTamanho();
  const { largura, altura } = encaixar(espaco, proporcao(orientacao));
  return (
    <div
      ref={ref}
      className="flex min-h-32 min-w-0 flex-1 items-center justify-center"
    >
      <div
        data-micah-monitor={orientacao}
        style={{ width: largura, height: altura }}
        className="relative flex shrink-0 items-center justify-center rounded-lg border border-border bg-foreground/[0.03] p-2 text-center text-[12px] text-muted-foreground"
      >
        {vazio}
        {children}
      </div>
    </div>
  );
}
