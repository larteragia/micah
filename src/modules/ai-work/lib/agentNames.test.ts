import { describe, expect, it } from "vitest";
import { unnamedOf } from "./agentNames";
import type { Stage } from "./fold";

const stage = (agent: string, ts?: string, worker?: Stage["worker"]): Stage =>
  ({ agent, items: ts ? [{ ts }] : [], worker }) as unknown as Stage;

describe("the births the app is asked to name", () => {
  it("go from the oldest to the newest, whatever the order on screen, and only the ones without a name", () => {
    const births = unnamedOf(
      [
        stage("agent-novo", "2026-12-23T12:00:00.000Z"),
        stage("agent-ja", "2026-12-23T11:00:00.000Z"),
        stage("agent-sem-hora"),
        stage("exec-abc", "2026-12-23T12:30:00.000Z", {
          kind: "executor",
          pid: 42,
          since: "2026-12-23T10:00:00.000Z",
        }),
      ],
      new Map([["agent-ja", "Gunnar"]]),
      Date.parse("2026-12-23T13:00:00.000Z"),
    );
    expect(births.map((b) => b.id)).toEqual([
      "exec-abc",
      "agent-novo",
      "agent-sem-hora",
    ]);
    // The name it had while only its process was known is this one's too.
    expect(births[0].alias).toBe("exec-pid-42");
  });
});
