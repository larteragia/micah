import { ArrowUp02Icon, Attachment01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useLayoutEffect, useRef, useState } from "react";

const DICA = "Descreva o que deseja criar ou ajustar...";

/** The draft lives as long as the tab: the stack hides it, never unmounts. */
export function CampoComunicacao() {
  const [rascunho, setRascunho] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the height follows the text.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [rascunho]);

  return (
    <div
      data-micah-campo=""
      className="mx-2 my-1 flex shrink-0 items-end gap-1 rounded-xl border border-foreground/25 bg-foreground/[0.06] p-1 pl-3 @sm:mx-4 @sm:gap-2 @sm:mt-2 @sm:mb-4 @sm:p-2 @sm:pl-4 transition-colors focus-within:border-primary/60"
    >
      <textarea
        ref={ref}
        rows={1}
        value={rascunho}
        onChange={(e) => setRascunho(e.target.value)}
        placeholder={DICA}
        aria-label={DICA}
        className="max-h-32 min-w-0 flex-1 resize-none self-center bg-transparent py-1 text-[13px] leading-5 outline-none placeholder:text-muted-foreground"
      />
      <button
        type="button"
        disabled
        aria-label="Anexar"
        title="Anexar: ainda não disponível nesta versão"
        className="flex size-7 shrink-0 @sm:size-9 items-center justify-center rounded-lg opacity-60"
      >
        <HugeiconsIcon icon={Attachment01Icon} size={20} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        disabled
        aria-label="Enviar"
        title="Enviar: ainda não disponível nesta versão"
        className="flex size-7 shrink-0 @sm:size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground opacity-60"
      >
        <HugeiconsIcon icon={ArrowUp02Icon} size={20} strokeWidth={2} />
      </button>
    </div>
  );
}
