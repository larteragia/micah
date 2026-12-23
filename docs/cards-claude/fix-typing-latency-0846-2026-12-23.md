# Card fix-typing-latency-0846-2026-12-23

**Coluna**: Fazendo · **Executor**: NETO (glm-5.3-flash, sob o PDI — 4 portões) · **Branch**: `fix/typing-latency-0846` (base b4f701e, worktree `/home/ubuntu/micah-wt-typing-latency` no santiago)

## Descrição
O micah 0.8.46 (b4f701e) introduziu ATRASO DE TECLA percebido pelo Rodrigo no desktop real (o 0.8.35 digita OK — veredito dele na mão). A janela de trabalho dele voltou ao 0.8.35; o pacote do sistema fica no 0.8.35 até o fix estar provado. A suspeita de origem é o código que entrou com o painel AI at Work/caixa global (card aiwork-caixa-global-segundo-plano-2026-12-22: commits aeaa50c, 06f29e0+a8f7567, e3333a1, a224530, release b4f701e).

Diagnóstico medido (P1, completo em docs/ronda-planos/fix-typing-latency-0846-2026-12-23/p1-medicao.md):
- O scan novo da caixa (`claude_worker_updates`, src-tauri/src/modules/fs/claude_workers.rs) faz `read_to_end` do TRANSCRIÇÃO INTEIRA em TODO ask, mesmo incremental (linha 291), e revarre o buffer inteiro com busca ingênua de bytes (`noticed_ids`, `call_row_of`, 5 marcadores por linha).
- Medido no pentium5 (rig isolado Xvfb+openbox, mesma máquina, mesmas sessões reais): 1 janela .46 com painel aberto lê **794MB em 86s (~9,2MB/s; ~30-50MB por tick de 5s)** — releitura do mesmo conjunto de sessões a cada tick. O .35 lê ~1MB/s (48MB/49s). WebKit do .46 a 22-36% contínuo vs ~0-7% no .35; spikes sincronizados com o tick.
- A latência de TECLA medida no rig (tecla XTEST→chegada no pty, n=40 por perna, 3 pernas): **.46 com painel aberto e vigia ativo: p50 4-5ms, p95 6-12ms; .35: p50 4ms, p95 5ms** — o atraso NÃO reproduz em X11 isolado. O burn (IO/CPU) é real e medido; o atraso de tecla percebido pelo Rodrigo vive na pilha real dele (WebKitGTK Wayland-native + NVIDIA, 3 janelas, sessões quentes com streams de subagente — onde a ronda do port mediu p95 1233ms no .46 vs 604ms no port .35).

## Critério de aceite (verificável)
1. **Releitura morta**: no build corrigido, um tick do vigia com nenhuma escrita nova nas sessões NÃO lê bytes de transcrição (stat+comparação de tamanho apenas); ask incremental lê SOMENTE a janela nova (+margem de call-row); a saída (linhas/pos/next_offset/total) é idêntica à do código atual — provado por testes novos em Rust comparando caminho completo vs janela no mesmo buffer.
2. **Leitura medida**: no rig P1 (mesma metodologia), o build corrigido com painel aberto derruba o volume lido de ~794MB/86s para próximo do .35 (<2MB/s em repouso), sem mudar a latência de tecla (p50/p95 estatisticamente iguais ao .35: diferença <5ms).
3. **Tecla sempre vence**: com input-aware defer ativo, um round do vigia não inicia enquanto o usuário digitou nos últimos 1500ms (teste vitest: tick com atividade recente não invoca feeds/listings; tick após ociosidade roda e os offsets continuam onde estavam — sem rescan full na retomada).
4. **Caixa continua funcionando**: funcionalidade da caixa global preservada — testes existentes do globalWorkers (a)-(h) passam sem mudança; novo worker vivo aparece e sai da caixa nos testes; suites completas 0 falhas (vitest + cargo).
5. **Sem mudança de comportamento visível**: caixa atualiza no mesmo ritmo quando NÃO se digita (5s); nada instalado no sistema; dpkg intocado no 0.8.35; janelas do Rodrigo intocadas.

## Comentários humanos (ordens verbatim)
- Rodrigo (~00:0x 23/12/2026): "não faça nada [o host não mexe em nada], spawne seus agentes e resolva esse problema no .46 — foi alguma coisa quando foi feito ISSO AQUI [painel AI at Work/caixa global, card aiwork-caixa-global-segundo-plano-2026-12-22] que causou ISSO [atraso no TYPING]".
- Rodrigo (emenda ~03:0x): "fala para seus agentes fazerem uma comparação nessa região do typing e o que outras coisas pode afetar, olhar naquele painel se tem algo, porque o atraso começou ali esse aqui [print do painel]: porque no .35 nao tem esse painel e digita ok".
- Rodrigo (pedido paralelo registrado no RAG, card próprio do host): o temporizador do painel mostra "pronta"/100% com requisição em andamento — pesquisar tecnologia leve (ts/rust) para mensurar progresso de requisição com tempo estimado. FORA do escopo deste card (máx. 1 card); registrado no RAG (eventos 149787+).
- Regras duras: pacote do sistema fica no 0.8.35; janelas do Rodrigo intocáveis (LEI 29); sem .bak (LEI 17); teste em janela NOVA minha; nada no memorium sem prova (§10/§11, chunks por etapa).

## Plano em etapas
- **P1 (FEITO)** — Diagnóstico com números: código file:line (read_to_end + varredura ingênua por ask/tick); medição de leitura/CPU/latência no rig Xvfb isolado (.46 vs .35; painel aberto = vigia ativo). Causa-raiz do BURN provada; o atraso de tecla não reproduz em X11 isolado (negativo honesto registrado) — o par 1233/604ms da ronda do port + veredito do Rodrigo localizam o fenômeno na pilha real. Documentado em p1-medicao.md.
- **P2** — Plano mínimo + auditoria separada: FIX 1 (Rust): ask incremental lê só a janela (seek; margem 256KB para call-row; fallback full em corrida de encolhimento; early-return quando offset==total sem ler nada; full scan só em rescan/encolhimento). FIX 2 (TS): input-aware defer — GlobalWorkersWatch.tick retorna imediatamente se o usuário digitou nos últimos 1500ms (sinal novo inputActivity, marcado no writeToSession/submitToLeaf); offsets preservados, retomada incremental sem rajada. Auditor glm-5.3-flash separado varre o checklist da casa antes de implementar.
- **P3** — Implementação na branch, suítes (vitest + cargo), build do binário de teste, mesma metodologia de medida do P1 no rig (leitura + latência antes/depois), teste funcional da caixa.
- **P4** — Relatório com números antes/depois + recomendação de release (o host decide publicar/instalar/validar na janela dele com o Rodrigo, no desktop real onde o sintoma vive).

## Auditorias
- Auditoria do plano (P2): glm-5.3-flash SEPARADO, com paraphrase do alvo e checklist da casa (alvo · entrada vazia/suja · encoding · timezone · concorrência com a ronda cavalomagico no mesmo repo · autorização · taxa/volume · falha externa · estado/persistência · regressão · segredo · rollback). Resultado registrado na seção Validação.
- Auditoria da implementação (P3): segunda auditoria sobre o diff final + suítes rodadas pelo auditor.

## Validação
- (a registrar: auditorias, suítes, medidas antes/depois, provas no rig)

## Rastro
- RAG: [HANDLE: etapa-fix-typing-latency-0846-2026-12-23-P1] (149242 intenção; chunks por etapa com cavalo-memory etapa-add).
- Medição P1: docs/ronda-planos/fix-typing-latency-0846-2026-12-23/p1-medicao.md
- Instrumentos do rig: pentium5 /tmp/neto-0846/ (stamper.py, typist.sh, sampler.sh) — xdotool/XTEST no Xvfb :99 apenas (ydotool/uinput PROIBIDO: entrega no foco da sessão GNOME real — incidente 149787).
- Incidente registrado para o host: ~132 chars "60x…" de teste caíram no PROMPT não-submetido da sessão claude de aba-5914d7f7 (rajas ydotool; nenhum Enter; limpeza bloqueada por LEI 29 — o host apaga ao voltar à aba) + 1 aba vazia no Brave.

## EXTENSÃO (ordem do Rodrigo 23/12 manhã): semáforo estático + % correto + ETA leve
- R1/R2/R4 WIP commitado (2ca635b local / ca4f572 santiago): os DOIS pulsos infinite mortos no CSS (micah-request-breathe da barra, micah-tab-breathe do glow das abas); semáforo estático verde-limão = trabalhando / LARANJA = terminou (barra + tile das abas com data-micah-glow-done via tabFinished); timer de 250ms do header removido (ETA lê o relógio no render; congela no silêncio). Lei do 100% intacta.
- R3 (plano na retomada, pós-liberação de carga — contrato da ÍRIS lido em /home/ubuntu/CavaloMagico/docs/ronda-planos/progresso-requisicao-2026-12-22/): (1) fold.ts settleOpenPrompt — done vira CONJUNTO (filhos vivos globais → running+bgPending); (2) transcript.ts taskEvent — 4ª forma hand-back; (3) progress/header — portões validacao/entrega/teste, rótulos respondido_aguardando_*, clamp <99, "pronta" reservado; (4) portar readTurns → lib/mensurador.ts (EMA α=0.3 buckets bg/simples, N≥5, curva como fallback, filtrar Cavalo); (5) as 5 provas de aceite da ÍRIS.
- Lei (verbatim): "100% é só quando estiver validade, entregue, testado".
