import { liveLeaves, resetLiveSessions } from "@/modules/tabs/lib/liveSessions";
import type { SessionClaim } from "@/modules/tabs/lib/sessionOwner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSignal } from "../lib/types";
import { handleSignal } from "./AgentNotificationsBridge";

vi.mock("@/modules/terminal", async (original) => ({
  ...(await original<typeof import("@/modules/terminal")>()),
  leafIdForPty: (id: number) => (id === 7 ? 11 : null),
}));

const X = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";

describe("the claude of a pane tells the owner rule", () => {
  let claims: SessionClaim[] = [];
  let gone: number[] = [];
  const say = (sig: Partial<AgentSignal>) =>
    handleSignal(
      { id: 7, kind: "session", agent: "claude", ...sig },
      {
        tabs: [],
        activeId: 1,
        focused: true,
        onActivate: () => {},
        claimSession: (claim) => claims.push(claim),
        claudeGone: (leafId) => gone.push(leafId),
      },
    );
  beforeEach(() => {
    resetLiveSessions();
    claims = [];
    gone = [];
  });

  it("an announced session is live before it is claimed", () => {
    say({ session: X.toUpperCase() });
    expect(liveLeaves().get(11)).toBe(X);
    expect(claims).toEqual([{ leafId: 11, session: X, proof: "anuncio" }]);
  });

  it("the exit leaves no live proof and hands the tab back", () => {
    say({ session: X });
    say({ kind: "exited" });
    expect(liveLeaves().size).toBe(0);
    expect(gone).toEqual([11]);
  });

  it("an id that is no session, or a pane that is gone, does nothing", () => {
    say({ session: "../x" });
    say({ id: 8, session: X });
    expect(liveLeaves().size).toBe(0);
    expect(claims).toEqual([]);
  });
});
