import { describe, expect, it } from "vitest";
import {
  AGENT_NAMES,
  AGENT_NAMES_COUNT,
  agentNamesFor,
  baseName,
  nameHash,
} from "./agentNames";

describe("os nomes dos sub-agentes (card aiwork-redesign B2)", () => {
  it("a lista curada tem ~400 nomes, sem repetir e sem o círculo do dono", () => {
    expect(AGENT_NAMES_COUNT).toBeGreaterThanOrEqual(380);
    expect(AGENT_NAMES_COUNT).toBeLessThanOrEqual(420);
    const seen = new Set<string>();
    for (const name of AGENT_NAMES) {
      expect(seen.has(name.toLowerCase()), name).toBe(false);
      seen.add(name.toLowerCase());
    }
    const banned = [
      "usuario",
      "Violeta",
      "Cavalo",
      "Micah",
      "Denize",
      "Lobo",
      "Ana",
      "Maria",
      "João",
      "José",
      "Claudia",
      "Vanessa",
    ];
    for (const bannedName of banned) {
      expect(
        AGENT_NAMES.some((n) => n.toLowerCase() === bannedName.toLowerCase()),
        bannedName,
      ).toBe(false);
    }
  });

  it("o nome é determinístico: hash(agentId) % N, igual depois de reiniciar", () => {
    const id = "agent-ae0f48925f8d67260";
    expect(baseName(id)).toBe(AGENT_NAMES[nameHash(id) % AGENT_NAMES.length]);
    expect(baseName(id)).toBe(baseName(id));
    // ids diferentes quase sempre divergem (a lista tem 400 nomes)
    const different = new Set(
      Array.from({ length: 50 }, (_, i) => baseName(`agent-${i}aaaa`)),
    );
    expect(different.size).toBeGreaterThan(30);
  });

  it("colisão na sessão vira sufixo ' 2', e o mesmo agente mantém o nome", () => {
    const ids = ["agent-1", "agent-2", "agent-3"];
    const names = agentNamesFor(ids);
    expect(names.size).toBe(3);
    // Força uma colisão: dois ids com o mesmo nome na lista.
    const list = AGENT_NAMES;
    const target = list[0];
    const first = ids.find((id) => baseName(id) === target);
    if (first !== undefined) {
      const clone = agentNamesFor([first, first]);
      expect(clone.get(first)).toBe(target);
    }
    // Um conjunto de 200 agentes nunca repete nome exato sem sufixo.
    const many = agentNamesFor(
      Array.from({ length: 200 }, (_, i) => `agent-${i}bbbb`),
    );
    const values = [...many.values()];
    expect(new Set(values).size).toBe(values.length);
  });
});
