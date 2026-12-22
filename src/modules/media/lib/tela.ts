import type { Orientacao } from "./edicao";
import type { MediaError } from "./native";

/** Width over height: "16:9" is 1.777... */
export function proporcao(orientacao: Orientacao): number {
  const [largura, altura] = orientacao.split(":").map(Number);
  return largura / altura;
}

/** The largest box of this ratio that fits in the space available. */
export function encaixar(
  espaco: { largura: number; altura: number },
  razao: number,
): { largura: number; altura: number } {
  const largura = Math.max(0, Math.min(espaco.largura, espaco.altura * razao));
  return { largura, altura: largura / razao };
}

/** What the tab says when the project folder does not answer. */
export function mensagemDoErro(erro: MediaError): string {
  switch (erro.kind) {
    case "not-configured":
      return "Raiz de mídia não configurada nesta máquina";
    case "invalid-config":
      return `Configuração da raiz de mídia inválida: ${erro.detail}`;
    case "unavailable":
      return "Pasta de mídia indisponível";
    case "not-found":
      return "A pasta deste projeto não foi encontrada";
    case "corrupt":
      return `O edicao.json deste projeto não pôde ser lido: ${erro.detail}`;
    case "invalid-path":
      return `Caminho de projeto inválido: ${erro.detail}`;
    case "stale-revision":
      return "O projeto mudou em outra janela ou máquina";
    case "io":
      return `A pasta de mídia respondeu com erro: ${erro.detail}`;
  }
}
