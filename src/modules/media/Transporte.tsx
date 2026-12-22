import {
  FullScreenIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  StopIcon,
  VolumeHighIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const SEM_MIDIA = "Nenhuma mídia para reproduzir";

const CONTROLES = [
  { rotulo: "Cena anterior", icone: PreviousIcon, cheio: true },
  { rotulo: "Reproduzir", icone: PlayIcon, cheio: true },
  { rotulo: "Pausar", icone: PauseIcon, cheio: true },
  { rotulo: "Parar", icone: StopIcon },
  { rotulo: "Próxima cena", icone: NextIcon, cheio: true },
];

export function Transporte() {
  return (
    <div
      data-micah-transporte=""
      className="shrink-0 border-b border-border pt-3 pb-3"
    >
      <input
        type="range"
        min={0}
        max={0}
        value={0}
        readOnly
        disabled
        aria-label="Posição"
        title={`Posição: ${SEM_MIDIA}`}
        className="block h-3.5 w-full appearance-none bg-transparent [&::-webkit-slider-runnable-track]:h-[3px] [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-foreground/20 [&::-webkit-slider-thumb]:mt-[-5.5px] [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
      />
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 @lg:grid @lg:grid-cols-[1fr_auto_1fr]">
        <span className="text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
          00:00 / 00:00
        </span>
        <div className="flex flex-wrap justify-center @lg:gap-5">
          {CONTROLES.map((c) => (
            <Controle key={c.rotulo} {...c} />
          ))}
        </div>
        <div className="flex @lg:justify-self-end @lg:gap-4">
          <Controle rotulo="Volume" icone={VolumeHighIcon} />
          <Controle rotulo="Tela cheia" icone={FullScreenIcon} />
        </div>
      </div>
    </div>
  );
}

function Controle({
  rotulo,
  icone,
  cheio = false,
}: {
  rotulo: string;
  icone: IconSvgElement;
  cheio?: boolean;
}) {
  return (
    <button
      type="button"
      disabled
      aria-label={rotulo}
      title={`${rotulo}: ${SEM_MIDIA}`}
      className="flex size-6 items-center justify-center rounded-md opacity-50 @sm:size-7"
    >
      <HugeiconsIcon
        icon={icone}
        size={20}
        strokeWidth={1.75}
        className={cheio ? "[&_path]:fill-current" : undefined}
      />
    </button>
  );
}
