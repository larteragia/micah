<div align="center">
  <img src="public/logo.png" width="144" height="144" alt="Micah" />

  # Micah

  **Terminal AI-native — seu trabalho com IA trabalhando ao seu lado, visivelmente.**

  ![version](https://img.shields.io/badge/vers%C3%A3o-0.8.47-blue) ![platform](https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS-lightgrey)
</div>

---

## O que é o Micah

O Micah é um ambiente de desenvolvimento leve e rápido onde o terminal, o editor e a IA vivem na mesma janela. É um terminal com renderização acelerada por GPU e **abas verdadeiras**: cada aba mantém sua sessão viva em segundo plano — inclusive sessões de agente (Claude) e sessões de `tmux` persistentes, que continuam rodando mesmo se você fechar a vista ou trocar de aba. Abra quantas abas quiser, organize em espaços de trabalho e tudo é restaurado do jeito que estava quando você volta.

- Terminal em blocos, com entrada de comando estilo editor e busca inline.
- Editor de código completo (todas as linguagens populares) com temas embutidos e modo Vim.
- Painel de código-fonte com grafo de commits real: branches e merges desenhados de verdade.
- Explorador de arquivos ao vivo, preview web de servidores locais e divisão de painéis.
- Leve: poucos MB instalados. Sem telemetria, sem conta, sem enrolação.

## Painel AI at Work

O painel que mostra o que a IA está fazendo agora — sem metáfora, sem cafézinho de espera: estado real.

### Os três portões de cada requisição

Toda requisição à IA fecha em três portões, na ordem. O painel só chega em **100%** quando os três estão fechados — nunca antes, nunca "parece que terminou":

```
✓ validar   ✓ entregar   ✓ testar        →  100% — 3/3 portões fechados
```

> **Regra da casa: o painel não mente.** Se os chips dizem algo, as palavras ao lado dizem o mesmo — os dois lados são a mesma fonte de verdade. E o percentual exibido é honesto: acompanha o tempo estimado da requisição e o estado real dela, não uma animação decorativa.

- **Sendo feito agora** — a requisição corrente da sessão, com os portões em linha própria e o progresso ao vivo. Você enxerga a execução de verdade, etapa por etapa.
- **Em segundo plano — por aba** — cada aba tem a sua própria caixa "Em segundo plano": os agentes que continuam trabalhando daquela aba ficam listados ali, visíveis e nomeados, enquanto você trabalha nas outras.

## Botões Vídeo e Imagem

Geração de mídia direto no fluxo do chat: um clique, um pedido em português, o resultado no projeto.

Na barra de entrada do chat ficam sempre à mão os dois botões de mídia. Você clica, descreve o que quer e o Micah cuida do resto:

```
[ Vídeo ] [ Imagem ]   descreva o que você quer gerar…            ( enviar ⏎ )
```

- **Imagem** — gera e edita imagens sem sair do chat. Por trás do botão existe a ponte de geração de imagem do Micah — o pedido sai da sua descrição e volta como imagem pronta.
- **Vídeo** — gera vídeos a partir da sua descrição. Por trás do botão roda a ponte de vídeo Kling, com rotas de nuvem e local e formatos 16:9 e 9:16.

O fluxo de uso:

1. Clique em **Imagem** ou **Vídeo** na barra de entrada — um novo projeto de mídia abre com o nome que você der.
2. Descreva o que quer no campo de comunicação do projeto — em português, sem sintaxe especial.
3. O resultado chega no chat e fica visível na área de visualização do projeto (imagem, vídeo, áudio e PDF também abrem no editor).
4. Tudo é salvo no projeto de mídia automaticamente — nada se perde entre sessões, e o painel AI at Work acompanha o trabalho daquele projeto.

Detalhes técnicos que ficam por conta do Micah: orientações 16:9 / 9:16 para vídeo e 4:5 / 1:1 para imagem, linha do tempo com transporte e monitor para vídeo, e revisões versionadas a cada salvamento.

## Modelos

Troque de modelo no seletor da barra de IA — as escolhas recentes ficam a um clique.

| Modelo | Papel no Micah |
| --- | --- |
| `glm-5.3-flash` | **Padrão.** Rápido e direto — é o modelo que abre com o app e o mais usado no dia a dia. |
| `Opus` | O trabalho pesado: planejamento longo, refatorações grandes e decisões difíceis. |
| `glm-5.4` | A geração seguinte da família GLM, disponível no mesmo seletor. |

Provedores próprios (BYOK) e modelos locais/offline também são suportados nas configurações, além de agentes customizados com prompt e ferramentas próprias.

## Ferramentas do agente

O que a IA pode usar de verdade dentro do Micah — tudo com portão de aprovação quando mexe no seu sistema.

| Ferramenta | O que faz |
| --- | --- |
| **Arquivos** | Ler, criar, editar, renomear, copiar, buscar (grep/glob) e vigiar mudanças em disco ao vivo. |
| **Git** | Status, stage por hunk, commit, push/pull, branches e histórico — com o painel visual de grafo de commits. |
| **Shell em segundo plano** | Comandos longos rodam em processo próprio e continuam quando você troca de aba. |
| **Workspace autorizado** | A IA só enxerga o que você autorizou. O perímetro de trabalho é explícito e visível. |
| **Histórico e sugestões** | Seu histórico de comandos vira sugestão inteligente na entrada do terminal. |
| **Segredos** | Chaves e credenciais guardadas no cofre do app, fora do texto e fora do código. |

## Atalhos e atualização

- `Ctrl+K` / `Cmd+K` — paleta de comandos
- `Ctrl+T` — nova aba de terminal
- `Ctrl+Enter` / `Cmd+Enter` — commit no painel de git
- Split de painéis (direita/baixo) e navegação entre painéis
- Alternar Shell / entrada de IA com um toque
- Perguntar à IA sobre a seleção atual
- Lista completa e editável nas configurações, seção Atalhos

O Micah tem **atualização automática embutida**: quando sai uma versão nova, o app avisa e instala sem você baixar nada. A **0.8.47** traz os portões do painel AI at Work em linha própria e os chips de estado mais legíveis na janela real. Distribuído para Linux (deb), Windows (instalador e msi) e macOS — tudo pela mesma [página de releases](https://github.com/larteragia/micah/releases/latest).

---

**Micah 0.8.47** — o terminal onde a IA trabalha de verdade.
*L'Arte Régia*
