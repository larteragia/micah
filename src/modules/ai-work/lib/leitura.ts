/** What the reading pane says of a thing the person clicked, whole. */
import { formatClock } from "./clock";
import type { WorkItem } from "./fold";
import { type LastRequest, requestRowWord } from "./header";
import { displayTitle } from "./layout";
import type { RequestReading } from "./requestReading";

export type Leitura = {
  titulo: string;
  blocos: { rotulo: string; texto: string }[];
};

/** What the person opened: a row, or one of the facts of the header. */
export type Alvo =
  | { tipo: "item"; id: string }
  | { tipo: "progresso"; pedido: string }
  | { tipo: "modelo" | "aba" | "atencao" };

const bloco = (rotulo: string, texto: string | null | undefined) =>
  texto ? [{ rotulo, texto }] : [];

/** Why a call is not running, in full, when its result does not say. */
const situacao = (item: WorkItem): string | null =>
  item.status !== "stale"
    ? item.backgroundTask === undefined
      ? null
      : item.status === "error"
        ? "Falhou. O comando em segundo plano terminou com erro."
        : item.status === "interrupted"
          ? "Interrompido. O comando em segundo plano foi parado antes do fim."
          : null
    : item.unproved
      ? "Sem como confirmar. Esta conversa roda em outra máquina, ou o sistema não deixa ver os processos: não dá para dizer daqui se o trabalho segue vivo."
      : "Encerrou sem aviso. O processo não existe mais nesta máquina e a conversa não registrou o fim.";

export function leituraDoItem(item: WorkItem): Leitura {
  const titulo = displayTitle(item);
  if (item.kind === "prompt")
    return {
      titulo: "Requisição",
      blocos: [
        ...bloco("Situação", requestRowWord(item)),
        ...bloco("Resumo da AI", item.declarado?.resumo),
        ...bloco("Pedido", item.input),
      ],
    };
  if (item.kind === "say")
    return { titulo: "Resposta", blocos: bloco("Texto", item.input) };
  return {
    titulo,
    blocos: [
      ...bloco("Situação", situacao(item)),
      ...bloco("Arquivo", item.file?.path),
      ...bloco("Entrada", item.input),
      ...bloco(
        "Saída",
        item.output ||
          (item.status === "running" ? "Ainda sem saída." : "Sem texto."),
      ),
    ],
  };
}

export function leituraDoCabecalho(
  tipo: Exclude<Alvo["tipo"], "item">,
  de: {
    modelo: string | null;
    aba: string;
    pasta: string | null;
    sessao: string | null;
    pedido: LastRequest | null;
    leitura: RequestReading;
    agora: number;
  },
): Leitura {
  if (tipo === "modelo")
    return {
      titulo: "Modelo",
      blocos: [...bloco("Modelo", de.modelo), ...bloco("Sessão", de.sessao)],
    };
  if (tipo === "aba")
    return {
      titulo: "Aba",
      blocos: [
        ...bloco("Nome", de.aba),
        ...bloco("Pasta", de.pasta),
        ...bloco("Sessão", de.sessao ?? "Nenhuma sessão nesta aba."),
      ],
    };
  if (tipo === "atencao")
    return {
      titulo: "Precisa de você",
      blocos: bloco("Aviso", "O agente desta aba pediu sua atenção."),
    };
  const { word, percent, estimate } = de.leitura;
  const gates = de.pedido?.gates;
  const dito = de.pedido?.declarado;
  const etapas = dito?.etapas ?? [];
  const recuo = dito?.recuouDe;
  return {
    titulo: "Progresso da requisição",
    blocos: [
      ...bloco("Situação", word),
      ...bloco("Resumo da AI", dito?.resumo),
      ...bloco(
        "Progresso",
        percent === null
          ? "A AI desta aba não declarou."
          : `${percent}%${recuo === undefined || percent === 100 ? "" : ` (recuou de ${recuo}%)`}`,
      ),
      ...bloco(
        `Etapas: ${etapas.filter((e) => e.feita).length} de ${etapas.length}`,
        etapas.map((e) => `${e.feita ? "✓" : "○"} ${e.nome}`).join("\n"),
      ),
      ...bloco("Estimativa", estimate),
      ...bloco("Declarado pela AI", formatClock(dito?.atMs, de.agora)),
      ...bloco(
        "Entrega",
        [
          `validar: ${gates?.validacao ? "feito" : "falta"}`,
          `entregar: ${gates?.entrega ? "feito" : "falta"}`,
          `testar: ${gates?.teste ? "feito" : "falta"}`,
        ].join("\n"),
      ),
    ],
  };
}
