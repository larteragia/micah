import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { Faixa, FaixaVazia } from "./Faixa";

export function Sequencia() {
  return (
    <Faixa
      titulo="Sequência do carrossel"
      adicionar="Adicionar imagem"
      icone={PlusSignIcon}
    >
      <FaixaVazia>As imagens do carrossel aparecem aqui</FaixaVazia>
    </Faixa>
  );
}
