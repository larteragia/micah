import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The honest notice of a conversation not found and the one hand that erases
 * the link (etapa 2 do card 7). The block itself is read off the source, the
 * way the glow test reads the watch's wiring off the app: the whole panel is
 * too wide a mount for a server render, and the pieces it is made of (the
 * pick, the pure restart, the semaforo branch, the missing set) are tested
 * where they live.
 */
const read = (path: string): string =>
  readFileSync(join(__dirname, path), "utf8");

const area = () => read("./AiWorkArea.tsx");
const app = () => read("../../app/App.tsx");

describe("the panel's notice and the button", () => {
  it("the missing block says what happened in words the screen owns, and no 'transcript'", () => {
    const source = area();
    expect(source).toContain(
      "A conversa desta aba não foi encontrada em lugar nenhum.",
    );
    expect(source).toContain(
      "Pode ter nascido em outra máquina ou ter sido apagada. Nada foi inventado.",
    );
    expect(source).not.toContain("O transcript dessa sessão");
    // No word the screen does not own inside the block of the notice: the
    // slice runs from its condition to the next phase of the same ternary.
    const at = source.indexOf('view.phase === "missing"');
    const end = source.indexOf('view.items.length === 0', at);
    expect(at).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);
    expect(source.slice(at, end)).not.toContain("transcript");
  });

  it("the button is a real button (keyboard works) and aciona the scope's hand", () => {
    const source = area();
    const tags: string[] = [];
    let from = 0;
    for (;;) {
      const at = source.indexOf("Começar outra conversa", from);
      if (at === -1) break;
      const start = source.lastIndexOf("<button", at);
      tags.push(source.slice(start, source.indexOf(">", at) + 1));
      from = at + 1;
    }
    // One live button in the notice, one waiting while the restart stands.
    expect(tags.length).toBe(2);
    for (const tag of tags) {
      expect(tag).toContain('type="button"');
      expect(tag).toContain("data-ai-work-recomecar");
    }
    const live = tags.find((tag) => tag.includes("onClick"));
    expect(live).toBeDefined();
    expect(live).toContain("scope.onRecomecar");
    // The restart waits for the new conversation: the button stays (laid
    // aside), the panel names it, and a second click types nothing twice.
    expect(tags.some((tag) => !tag.includes("onClick"))).toBe(true);
    expect(source).toContain("data-ai-work-recomecando");
    expect(source).toContain("scope.recomecando");
    expect(app()).toContain("isRecomecando");
  });

  it("the failure of a restart says one short phrase under the button (L2)", () => {
    const source = area();
    // The notice block carries the phrase the scope hands over, marked for
    // the tests, before the button itself.
    const at = source.indexOf("data-ai-work-recomecar-erro");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(
      source.indexOf("scope.onRecomecar && pick.session"),
    );
    expect(source).toContain("scope.recomecarErroDe");
  });

  it("the click never loses the link: mark, warm, type, and only `typed` erases (L2, L3)", () => {
    const source = app();
    // The restart is marked BEFORE anything is asked of the backend — the
    // double click reads as no from the first word on.
    const marcado = source.indexOf("noteRecomecando(leafId)");
    const pedido = source.indexOf("pty_aba_new_conversation");
    const apagado = source.indexOf("recomecar(leafId, session)");
    expect(marcado).toBeGreaterThan(-1);
    expect(pedido).toBeGreaterThan(marcado);
    // The link is erased only after the backend answered `typed`: the erase
    // stands after the invoke, inside the same try, before any catch.
    expect(apagado).toBeGreaterThan(pedido);
    const catchAt = source.indexOf("} catch (e)", pedido);
    expect(catchAt).toBeGreaterThan(apagado);
    // A failure keeps the link (nothing was erased), brings the button back
    // and says what happened — the phrase goes into the restart store with
    // the leaf (one call now: no window-wide error state any more).
    expect(source.slice(catchAt, catchAt + 600)).toContain("dropRecomecando");
    expect(source.slice(catchAt, catchAt + 600)).toContain("Não começou");
    // The typing is the backend's own shepherd — the command and the checks
    // of an idle shell happen there, never a blind submitToLeaf.
    expect(source).not.toContain("submitToLeaf(leafId, command)");
    // The error state of the whole window is gone: the phrase lives per leaf
    // in the restart store (claudeResumeBoot), never in a useState here.
    expect(source).not.toContain("setRecomecarErro");
    expect(app()).toContain("recomecarErroOf");
  });

  it("the ceiling released the button, but a late `typed` still cures; a second click in the interval reads `already` (M4)", () => {
    const source = app();
    // Only `typed` erases, and the erase runs with no restart-mark re-check
    // between the answer and recomecar: the ceiling of 60 s dropping the
    // mark does not unmake a conversation that was born — the late answer
    // cures the link all the same.
    const typed = source.indexOf('answer.state !== "typed"');
    expect(typed).toBeGreaterThan(-1);
    const cure = source.indexOf("recomecar(leafId, session)");
    expect(cure).toBeGreaterThan(typed);
    expect(source.slice(typed, cure)).not.toContain("isRecomecando");
    // A second click inside the interval reads the backend's own IN_FLIGHT
    // claim as `already` (the shepherd holds the key until it ends): one
    // short phrase, never a second typing.
    expect(source).toContain('case "already"');
    expect(source).toContain("outra retomada está em andamento neste painel");
  });

  it("the button only exists where the backend can read the pane's screen (L3)", () => {
    const source = app();
    expect(source).toContain("IS_LINUX");
    expect(source).toContain("terminal.blocks === true");
    expect(source).toContain("env.kind");
  });

  it("a live claude for the session swaps the notice for the new-conversation state, buttonless (2d)", () => {
    const source = area();
    // The JSX branch, not the emptyList flag that mentions the same phase.
    const at = source.lastIndexOf('view.phase === "missing"');
    const end = source.indexOf("view.items.length === 0", at);
    expect(at).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);
    const bloco = source.slice(at, end);
    // The state the screen owns, read off the scope's live-claude predicate.
    expect(bloco).toContain("scope.sessaoVivaDe");
    expect(bloco).toContain("Conversa nova nesta aba.");
    expect(bloco).toContain("O primeiro pedido aparece aqui.");
    expect(bloco).toContain("data-ai-work-nova");
    // No hand at all in the new-conversation state: nothing to restart, the
    // conversation is being born. The block between the nova marker and the
    // notice's own carries no button.
    const nova = bloco.indexOf("data-ai-work-nova");
    const aviso = bloco.indexOf("data-ai-work-missing");
    expect(nova).toBeGreaterThan(-1);
    expect(aviso).toBeGreaterThan(nova);
    expect(bloco.slice(nova, aviso)).not.toContain("<button");
    // The scope hands the predicate over, and App reads it off the live
    // leaves of THIS tab's panes only.
    expect(source).toContain("scope.sessaoVivaDe?.(pick.session)");
    expect(app()).toContain("sessaoVivaDe");
    expect(app()).toContain("liveLeaves()");
  });
});
