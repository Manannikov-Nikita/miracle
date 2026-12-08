import { describe, expect, it } from "vitest";
import {
  agentObjectLinkInputSchema,
  formatAgentObjectLink,
  parseAgentObjectLink,
  type AgentObjectLink,
} from "../src/shared/agent-object-link";

const id = "e929d330-86b4-4bd0-9e7d-24d04a2d1135";
const profileScope = "8d20a876-536a-4820-be39-95bc2e20b51b";
const file = "Исследования/A [1] (итог) #тест & ? + %2F.md";

describe("agent object links", () => {
  it.each<AgentObjectLink>([
    { kind: "file", path: file, line: 42 },
    { kind: "query", id, line: 1 },
    { kind: "board", id, edgeId: "a→b #2" },
    { kind: "presentation", id, slideId: "Slide 2", nodeId: "[12] (margin)" },
    {
      kind: "notebook",
      connectionId: id,
      path: "Отчёты/A.ipynb",
      cellId: "cell-123",
      profileScope,
    },
    { kind: "remote-file", connectionId: id, path: file, line: 3 },
  ])("retains the exact $kind target in a Markdown destination", (target) => {
    const url = formatAgentObjectLink(target);
    expect(url).not.toMatch(/[\s()[\]#<>]/u);
    expect(parseAgentObjectLink(url)).toEqual(target);
  });

  it.each([
    "https://object?kind=file&path=report.md",
    "miracle://object.evil?kind=file&path=report.md",
    "miracle://object?kind=file&path=report.md&path=other.md",
    "miracle://object?kind=file&path=report.md#L1",
    "miracle://object?kind=file&path=%2e%2e%2fother.md",
    "miracle://object?kind=file&path=C%3A%2Ftemp%2Fother.md",
    "miracle://object?kind=file&path=.miracle%2Fdatabase",
    "miracle://object?kind=file&path=report.md&line=0",
    "miracle://object?kind=file&path=report.md&line=1.5",
    "miracle://object?kind=file&path=report.md&line=9007199254740992",
    "miracle://object?kind=file&path=report.md&cellId=a",
    `miracle://object?kind=board&id=${id}&nodeId=a&edgeId=b`,
    `miracle://object?kind=board&id=${id}&slideId=1`,
    `miracle://object?kind=notebook&connectionId=${id}&path=report.ipynb&cellIndex=0`,
  ])("rejects an incomplete, ambiguous or unrelated address %s", (href) => {
    expect(parseAgentObjectLink(href)).toBeUndefined();
  });

  it("only lets the server bind a generated notebook link to a saved profile", () => {
    const target = {
      kind: "notebook",
      connectionId: id,
      path: "report.ipynb",
      profileScope,
    };
    expect(agentObjectLinkInputSchema.safeParse(target).success).toBe(false);
  });
});
