# P1 — Levantamento — card aiwork-header-progresso-2026-12-22

Data: 2026-12-22 · Executor: sessão micah (janela do Rodrigo) · Base: `cb03734` "Micah v0.8.40" (= main ~/micah-publico = release v0.8.39/v0.8.40 no ar, id 493059681, Latest).

## O que o Rodrigo pediu (comentários humanos do card — verbatim, mandam acima de tudo)

1. "o nome do modelo sairá dali e vai lá pra cima na mesma linha que AI at Work do lado oposto, perto da margem direita."
2. "Ao lado da % que vai subir um pouco vai uma barra verde limão pulsante igual ao símbolo dos ícones nas abas."
3. "Essa barra irá correr da esquerda pra direita a medida que o % sobe, ela terá 2px de altura."
4. "O 100% não deve acontecer só porque a AI responde qualquer merda ou renova com seu reinício. O 100% só se da quando a requisição é 100% cumprida, validada, testada e entregue."
5. "Já tinha uma laranja aí embaixo do %, localize e remova."
6. "No lugar do nome do modelo que foi lá pra cima, em a parte mais complexa: A criação de uma estimativa de quanto tempo a requisição acima ficará pronta, esse tempo deve ir atualizando a medida que a ai avança pro fim."

Screenshot do Rodrigo: painel com "AI at Work" (cinza) / "micah" (laranja) / "Última requisição: respondido" / "100%" / badge "glm-5.3". `/home/ubuntu/.claude-micah/image-cache/clip-20261222-154114-1284347.png`.

## Código real lido (file:line no cb03734)

**Header do painel — 5 layers, 200px (`AiWorkArea.tsx:1285-1336`)**:
1. `layer="title"` (h-8): `<h1>AI at Work</h1>` sozinho (`:1293-1305`). AQUI o badge do modelo ENTRA à direita (E3). Obs.: teste `AiWorkArea.test.tsx:521` hoje exigia `title not toContain data-ai-work-model-name` — ordem do Rodrigo de 20/12 que o pedido de hoje SUBSTITUI (a linha do título volta a receber conteúdo, agora o modelo). Teste atualiza junto.
2. `layer="tab"` (h-10): nome da aba laranja + nota cavaloTui — INTACTO.
3. `HeaderFacts` (`HeaderFacts.tsx:45-151`):
   - `layer="request"`: "Última requisição:" + pill do estado ("respondido" `lib/header.ts:20-25`) + título do pedido (2 linhas) — INTACTO.
   - `layer="progress"` (h-3.5, `:108-117`): monta `RequestProgress` por `key=request.id` (próxima requisição recomeça do 0).
   - `layer="model"` (h-8, `:118-148`): badge do modelo (pill mono `data-ai-work-model-name`) + "Precisa de você" à direita (`ml-auto`, `:135-147`). Modelo SAI daqui (E3); estimativa ENTRA; "Precisa de você" FICA à direita.
4. `RequestProgress.tsx:30-102`: percent em texto (11px, metaSurface, `:78-88`) ACIMA da barra 1px laranja (`h-px`, `palette.accent.bar` = `created.bg` laranja, `:92-99`). Clock próprio: `startProgressClock` 250ms (`lib/progress.ts:99-113`), só enquanto open. aria "Estimativa do tempo da última requisição".

**O que decide o número — `lib/progress.ts` (pura)**:
- `CURVE` (`:29-49`): calibrada nos 2440 requests fechados por end_turn em 20/12 — fração do tempo passado em t segundos; cresce rápido (53,5% em 10,8s), rasteja depois (74,7% teto).
- `fractionElapsed` (`:52-64`): interpolação log entre nós.
- `requestProgress` (`:80-96`): null→none/0; **todo status fechado → `{done, 100}`** (é o "100% por qualquer resposta" que o Rodrigo derruba — item 4); running/stale → `min(99, curva*100)` (`RUNNING_CEILING=99`).
- `timed=false` (espelho do Cavalo, `lib/header.ts:126` + `lib/cavaloTranscript.ts`): startedMs = momento em que o painel viu (RequestProgress `useState(seenAt)`), nunca mais que a verdade.

**Tempo restante (parte complexa, item 6)**: a curva diz f(t) = fração do tempo total decorrida em t. Inversão exata da própria curva: total = t/f ⇒ **restante = t·(1−f)/f**. No primeiro nó linear isso dá um total constante de 12s (12s−t restante); nos rasteiros cresce honesto (ex.: aos 490s, f=0,65 ⇒ total ≈754s, restante ≈264s; aos 11296s ⇒ restante ≈64min — a curva nunca promete o fim). Formatação pt-BR: `~12s` / `~4 min` / `~1 h 4 min` (ceil, nunca promete menos). done → "pronta". Fechado sem done → vazio (o estado já está dito pelo pill "falhou"/"interrompido"/"sem atividade").

**Semântica do 100% (item 4)**: o painel não julga se a resposta "cumpriu" — o ÚNICO sinal objetivo de entrega que o transcript oferece é o fim do turno com status `done` (end_turn). Regra nova: done → 100% (único caminho); error/interrupted/stale → percent CONGELA no valor corrente (o clock para junto com o percent — elapsed congelado no último now lido), nunca 100/99; reinício da sessão (Fênix) nunca dá 100: a requisição antiga cai em stale (congela) e a nova recomeça do 0.

**O verde-limão das abas (referência do item 2)** — `src/styles/globals.css:706-779`: `--micah-glow-lime: #bef264`; tile `[data-tab-icon-tile][data-micah-glow]` com radial-gradient + 3 box-shadows lime e respiração `@keyframes micah-tab-breathe 2.4s ease-in-out infinite` (opacity via `--micah-breath` 0,45→1→0,45, com dip em 46%); `prefers-reduced-motion: reduce` desliga. A barra nova usa A MESMA cor e a MESMA respiração (keyframe próprio espelhando os valores, 2px de altura, width = percent).

**Barra laranja a remover (item 5)**: única escrita em `RequestProgress.tsx:97` (`palette.accent.bar`). Outro uso de `accent`: só `accent.text` (nome da aba laranja, `AiWorkArea.tsx:1314` — INTACTO). `accent.bar` (`palette.ts:443-446`) fica sem uso → remover do tipo/campo e do comentário doc (a barra do tempo deixa de existir; a % ganha a barra lime).

**Testes que o card reescreve** (mesma superfície, ordens novas do dono):
- `RequestProgress.test.tsx`: espera barra 1px laranja da paleta (`:89-110, :130-…`), percent acima da barra, `width:N%`, CLOSED "requisição encerrada" no aria.
- `HeaderFacts.test.tsx`: "camada 4: o nome do modelo sai na tela" (`:61-69`), ordem request < model (`:106-119`).
- `AiWorkArea.test.tsx`: `data-ai-work-model-name` no header (`:252-253, :594`), NÃO no título (`:521`), ausência sem modelo (`:359, :371`).

## Ambiente medido

- Worktree NOVO `~/micah-wt-header` (branch `card/aiwork-header-progresso-2026-12-22`, base `cb03734`) — NUNCA na NAS (NAS WORK GUARD; cifs×ext4 medido no card irmão).
- node v22.22.3 · pnpm 11.9.0 · cargo 1.97.1 · versão atual 0.8.40 (package.json/tauri.conf.json).
- Suíte base (medida na E3 do card fantasmas hoje, mesmo tronco): vitest 164 arquivos / 1489 testes PASS; cargo test exit 0; clippy 1 warning pré-existente (`clippy::if_same_then_else`, lib micah) em código Rust intocado por este card.
- Diff não toca Rust (só `src/modules/ai-work/*`, `src/styles/globals.css`, versão). Risco de regressão Rust ≈ 0; suíte inteira roda mesmo assim (portão).
- App do Rodrigo no pentium5: 0.8.39 no dpkg (0.8.40 pendente de SIM dele, card irmão). Lei 29: instalação/prova em JANELA NOVA, nada fecha a janela dele.

## Card irmão e fila

- `aiwork-fantasmas-segundo-plano-2026-12-22` (Fazendo): P4 validação independente APROVADA 7/7 (15:50-16:00 UTC), release v0.8.40 = Latest lida do ar, merge `cb03734` = base deste card. Pendência única lá: instalação pendente do SIM. Este card nasce DE `cb03734`, empilha v0.8.41.
- LEI DO PAINEL (18/12): listas mais ANTIGO no topo... corrigida pela ordem definitiva 19/12 ([HANDLE: aiwork-ordem-definitiva]): mais NOVO no TOPO, descendente — intacta por este card (nenhuma lista muda).
- Ordem 20/12 11:2x "nada escrito ao lado de AI at Work" é SUBSTITUÍDA pelo pedido de hoje do próprio autor (o modelo vai pra essa linha). Registrado no card como reescrita de critério PELO AUTOR (executor não reescreve).
