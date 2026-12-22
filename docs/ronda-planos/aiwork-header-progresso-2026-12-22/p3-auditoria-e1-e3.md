# P3 — Auditoria das etapas E1–E3 — card aiwork-header-progresso-2026-12-22

- **Auditor**: glm-5.3-flash, SESSÃO NOVA (auditoria P3), santiago (Oracle). HOJE = 2026-12-22.
- **Objeto**: a EXECUÇÃO de E1, E2 e E3 no worktree `/home/ubuntu/micah-wt-header` (branch `card/aiwork-header-progresso-2026-12-22`): commits `b5f7dc4` (E1), `4d94834` (E2+E3), `673b312` (fix CSS). Itens 1–7 do critério de aceite (o 8 é release/E5, fora deste escopo). Nada foi modificado; este relatório é o único artefato.
- **Leituras obrigatórias feitas**: memorium.yaml (SÓ LEITURA — LEI 28; LEIs 02/03/17/29 observadas); RAG da Oracle (`etapa aiwork-header-progresso-2026-12-22` = P1-P2 APROVADA; `search "aiwork-ordem"` = doutrina VIGENTE `aiwork-ordem-definitiva`, 19/12: mais NOVO no TOPO); card integral com os comentários humanos verbatim.

## Provas de execução próprias (números LIDOS por esta auditoria, não herdados)

- `npx vitest run`: **164 arquivos, 1495 testes, 1495 passaram, 0 falharam** (163,93 s).
- `npx tsc --noEmit`: **exit 0, zero saída**.
- Inversão da curva RECALCULADA com tabela transcrita à mão do código (sem usar as funções do módulo):
  - t=1,139 s → f=0,095 → restante **10850,5 ms** (total 11.989,5 ms) — bate com o card e com progress.test.ts:231.
  - t=490,3 s → f=0,65 → restante **264007,7 ms** (total 754307,7 ms = 754,3 s) — bate com a prova do P2.
  - t=11296 s → f=0,747 → restante **3825820,6 ms** (total 15121820,6 ms = 15.121,8 s) — bate com o card e progress.test.ts:235.
  - Primeiro segmento linear: restante(75 ms)=**11925 ms** = 12 s − 75 ms (total constante 12 s); restante(0)=restante(−5 s)=restante(NaN)=**null**.
  - Teto running: 65% em 60 s, 74% em 1 h, **75% em 1 ano** — nunca 99 nem 100 sem `done` (RUNNING_CEILING=99 só apareceria se a tabela mudasse; hoje o teto real da curva é 74,7%→75).
  - Rótulos: ~11s | ~5 min | ~1 h 4 min; ceil: 1,2→~2s, 59,2→~1 min, 3599→~1 h, 3600→~1 h, 3601→~1 h 1 min, 3825,8→~1 h 4 min — todos conferidos contra remainingText (progress.ts:143-151).

## Verificação item a item do critério de aceite (1–7)

**1. Modelo no topo — OK.** `data-ai-work-model-name` renderiza DENTRO de `data-ai-work-layer="title"` (AiWorkArea.tsx:1296-1325), depois do `<h1>AI at Work</h1>`, com `ml-auto` (empurrado à margem direita), pill mono (`rounded-full border px-2 py-px font-mono text-[11px]` + `palette.pill`, :1318-1320). `grep 'layer="model"'` em src/ = **vazio** (a layer não existe mais). Prova travada em AiWorkArea.test.tsx:530-546 (model-name dentro da layer title, ml-auto/truncate/rounded-full/font-mono/pill) e HeaderFacts.test.tsx:66-70 (nenhum model-name no HeaderFacts).

**2. % e barra na mesma linha — OK.** RequestProgress.tsx:70-91: a linha é um `flex w-full items-center gap-2` (`data-ai-work-progress-text`), o número (`{percent}%`) e o fill NA MESMA linha; fill `h-[2px]`, `style={{width: `${percent}%`}}`, dentro de um `flex-1` ao lado do número, correndo E→P. Sem texto acima da barra; a layer da barra é a de 12 px (`h-3`, HeaderFacts.tsx:138-141 — "a % sobe um pouco": era 14 px). Travado em RequestProgress.test.tsx:121-154 (uma linha, h-[2px], width=percent) e HeaderFacts.test.tsx:198-232.

**3. Verde-limão pulsante — OK.** globals.css:708-711: fill `background: var(--micah-glow-lime, #bef264)` — a MESMA literal do glow das abas (`[data-tab-icon-tile]`, globals.css:780). Ritmo: `@keyframes micah-request-breathe` (:713-729) espelha ponto a ponto `micah-tab-breathe` (:760-777: 0,45→1@38%→0,86@46%→0,98@60%→0,45) e usa o MESMO **2,4s ease-in-out infinite** (:732 vs :809). `prefers-reduced-motion` desliga (:735-739, `animation: none`). O pulso corre SÓ em `[data-ai-work-progress="running"]` — done barra cheia parada, held congela junto. Cores fora do TSX: RequestProgress.test.tsx:197-222 trava que o fill não carrega classe `bg-/text-/border-` e que o único style inline é a width.

**4. Laranja removido — OK.** `grep -rn "accent\.bar" src/` = só 2 ocorrências, ambas em TESTES como asserção NEGATIVA (`accent.bar` deve ser undefined: RequestProgress.test.tsx:220, AiWorkArea.test.tsx:581). palette.ts:375 e :445-447: `accent` virou `{ text }` apenas; `accent.text` (nome da aba laranja) INTACTO e renderizado em AiWorkArea.tsx:1334. Travado em aiWorkVisual.test.ts (:71-88: accent.text laranja em todos os temas/variantes + bar undefined) e AiWorkArea.test.tsx:570-601.

**5. Estimativa no lugar do modelo — OK.** Layer `estimate` (HeaderFacts.tsx:150-184) com `estimateLabel`: running ⇒ "pronta em ~X" atualizando (mesma leitura de `now` da barra, :84-87); done ⇒ "pronta"; error/interrupted/stale ⇒ vazio (nada falso); sem requisição ⇒ vazio. "Precisa de você" MANTIDA à direita da última linha (`ml-auto`, :171-183) e proibida de voltar ao título (aiWorkVisual.test.ts:1030-1039). Travado em HeaderFacts.test.tsx:234-264, progress.test.ts:274-296 e AiWorkArea.test.tsx:604+ (estimate sem model-name).

**6. 100% só na entrega — OK, com 1 achado (A1, abaixo).** done ⇒ 100 é o ÚNICO caminho (progress.ts:121); error/interrupted/stale ⇒ state "held" com o percent da curva no now congelado (nunca 100/99); startedMs null/NaN ⇒ elapsed 0 ⇒ 0%; carimbo futuro ou now NaN ⇒ 0%; curva flat em 74,7% ⇒ 75 de teto. Testes: progress.test.ts:114-224 (inclui NaN, futuro, 1 ano, os 3 held), HeaderFacts.test.tsx:107-134 (os 5 status com data-ai-work-progress="running|held"), RequestProgress.test.tsx:62-119. Requisição nova: `key={lastRequest?.id ?? "none"}` (HeaderFacts.tsx:143) + âncora por id (ref, :78-83) — **veja A1**.

**7. Regressão zero — OK.** LEI DO PAINEL: nenhum dos 3 commits toca `lib/layout.ts` (git show --stat: vazio; os identificadores newestOnTop/newestFirst nem aparecem no diff combinado); `aiWorkOrder.test.ts` (trava "MAIS NOVO NO TOPO" por zona, :27-28/:67) INTACTO e verde; guard "keeps every list newest on top: no flex-col-reverse, no reverse, no unshift" (aiWorkVisual.test.ts:874) intacto. Layer "request" intacta (HeaderFacts.tsx:91-134; AiWorkArea.test.tsx:603-621). Nome da aba laranja intacto. O guard da linha do título foi reescrito HONESTAMENTE: a proibição de 20/12 ("nada ao lado do título") era do PRÓPRIO autor e foi substituída por ele NESTE card (comentário verbatim no card) — o teste agora EXIGE model-name + ml-auto na linha do título e mantém proibidos desc/last-action/attention/tab-name (aiWorkVisual.test.ts:984-1007). Suíte inteira verde (números acima). Partes de E4 que não são minhas (cargo test, clippy, biome, build de produção) pertencem à etapa E4 e não foram executadas nesta auditoria.

## Achados

- **A1 — estado/concorrência — MÉDIO-BAIXO, não bloqueante, correção recomendada antes do release (E5).** A âncora da requisição sem carimbo utilizável fica presa ao RELÓGIO DE MONTAGEM do HeaderFacts, não ao instante em que o painel viu AQUELA requisição. HeaderFacts.tsx:67 `const [seenAt] = useState(() => clock());` roda UMA vez (montagem); :78-83 atribui `{ id: lastRequest.id, at: seenAt }` a cada id novo. O HeaderFacts não remonta por requisição (AiWorkArea.tsx:1350-1354, sem key) — só o RequestProgress remonta (key em :143), e ele é sem estado. Consequência medida por leitura de código: num espelho da TUI do Cavalo (`timed=false`, caminho opt-in, desligado por padrão — AiWorkArea.tsx:907-908) ou num pedido cuja linha perdeu o carimbo, um pedido NOVO com o painel já aberto há horas NÃO recomeça do 0: a % abre em até 75% e a estimativa conta de ~1 h 04 min para baixo. NUNCA pinta 100/99 (a regra dura do item 6 intata e testada) e o congelamento continua correto; em sessões com carimbo (todas as do harness) o impacto é ZERO, pois o carimbo vence (header.ts:85). A doc do próprio header.ts:77-79 ("the moment the panel first saw THAT request — which is never more than the truth") e o comentário de HeaderFacts.tsx:74-76 ("the next one starts fresh") prometem o que o código não entrega. Correção é de 1 linha (atualizar a âncora com `clock()` na troca de id, de preferência em efeito, não no render). Os testes existentes não pegam porque são server-render (instância nova a cada render).
- **A2 — regressão/teste — MENOR.** O gate RUNNING-ONLY do relógio (exigência F2 do P2) está correto POR INSPEÇÃO (HeaderFacts.tsx:66-72: o interval só existe com `status === "running"`; o cleanup do useEffect para o intervalo na troca de status/desmonte; `now` e a estimativa leem o MESMO now congelado — F5 ok) mas NÃO tem teste no nível de componente: os testes de HeaderFacts/RequestProgress são server-render (renderToStaticMarkup), que não executa useEffect; o que está travado é só o intervalo unitário (progress.test.ts:299-334, 250 ms, 1 intervalo, start/stop). Um teste com fake timers sobre o componente trancaria o gate contra regressão.

## Checklist por categoria

| Categoria | Veredito | Evidência |
|---|---|---|
| Alvo | ok | Itens 1–7 verificados acima; parágrafos dos comentários humanos implementados um a um |
| Entrada vazia ou suja | ok | Sem requisição: layers vazias, sem aria-valuenow, sem texto falso (RequestProgress.test.tsx:108-119); carimbo malformado/NaN/futuro ⇒ 0% ou null (progress.test.ts:207-224, 244-255) |
| Encoding | ok | 13/13 arquivos tocados UTF-8 válidos (iconv); pt-BR correto no markup ("Estimativa de quanto tempo falta…", "pronta em ~X", "Precisa de você") |
| Timezone e data | ok | Tudo delta de epoch (progress.ts/header.ts); nenhum fuso novo introduzido (grep Intl/toLocaleTimeString no módulo tocado = vazio) |
| Concorrência | achado A1 + ok | 1 intervalo só, cleanup no useEffect (:69-72), remount por key=request.id (:143); âncora por id viciada na montagem (A1) |
| Autorização | ok | Ordem direta do Rodrigo 22/12 ~15:41 com screenshot (card, seção Descrição); ordem de 20/12 substituída PELO AUTOR no próprio card; trabalho em worktree local, NUNCA na NAS; instalação/pentium5 fica no E5 com SIM (Lei 29) |
| Limite de taxa e cota | fora de escopo | Nenhuma chamada externa nova; leitura local de transcript |
| Volume | ok | Tick de 250 ms só enquanto running; leitura O(1) por tick (AiWorkArea.tsx:978-981) |
| Falha externa | fora de escopo | Nenhuma dependência externa nova |
| Estado e persistência | ok (com A1) | now congela junto com o status (gate running-only); nada persistido; percent/estimativa da MESMA leitura (F5) |
| Regressão | ok | LEI DO PAINEL intacta (layout.ts fora do diff; aiWorkOrder.test.ts e guard :874 intactos); layer request, aba laranja, "Precisa de você" preservados; 1495/1495 verdes; tsc 0 |
| Segredo em claro | ok | Varredura dos 3 diffs (sk-, api_key, secret, password, token, Bearer, AKIA, PEM) = 1 falso positivo (título de teste sobre "token duration" de transição CSS) |
| Rollback | ok | Sem .bak/.orig (find vazio; LEI 17); 3 commits limpos e escopados (b5f7dc4 = E1 + 2 relatórios; 4d94834 = exatamente os 13 arquivos do card; 673b312 = só globals.css 41/41); squash na main ⇒ revert único como o card promete; árvore limpa |

AUTORIZAÇÃO, SEGREDO EM CLARO e ROLLBACK conferidos expressamente — nenhum sai por baixa frequência.

## Nota de integridade do diff

`4d94834` toca SÓ os 13 arquivos do card (conferido contra o enunciado, um a um). Nenhuma formatação alheia, nenhum arquivo fora do escopo, nenhuma ordenação de lista tocada. `673b312` é somente a movimentação do bloco da barra no globals.css para ANTES do comentário `/* Tab glow:` (:741) — necessário porque `src/styles/tabGlow.test.ts:12` lê o stylesheet do comentário até o fim (`slice(css.indexOf("/* Tab glow:"))`); a leitura do glow ficou intata e verde.

## VEREDITO

- **E1 — APROVADA.** lib/progress.ts: done⇒100 único caminho (com startedMs null/NaN, now NaN, carimbo futuro, 1 ano); held para error/interrupted/stale com percent da curva no now congelado, nunca 100/99; running ≤75 real; inversão t·(1−f)/f recalculada à mão em 3 pontos (10.850,5 ms / 264.007,7 ms / 3.825.820,6 ms) + primeiro segmento 12 s; formats ceil corretos; clock 250 ms unitado. Testes exaustivos (F1 cumprida).
- **E2 — APROVADA, com 2 achados não bloqueantes (A1 médio-baixo, A2 menor).** % e barra numa linha, 2 px, width=percent, lime #bef264 e respiração 2,4s idênticas ao glow das abas (keyframes espelhados, mesmo seletor de cor), cor fora do TSX, pulso só em running, reduced-motion desliga; layer "model"→"estimate" com estimativa nos estados certos e "Precisa de você" à direita; gate running-only correto por inspeção (F2), sem teste de componente (A2); âncora por requisição viciada na montagem para sessões sem carimbo (A1).
- **E3 — APROVADA.** Badge do modelo (pill mono) na layer "title", ml-auto, margem direita; HeaderFacts sem prop model; layer "model" extinta; guards do aiWorkVisual reescritos com honestidade (reflexo da ordem nova do autor, proibições antigas mantidas exceto a revogada por ele próprio); LEI DO PAINEL, layer "request", aba laranja e ordem mais-novo-no-topo intatos.
