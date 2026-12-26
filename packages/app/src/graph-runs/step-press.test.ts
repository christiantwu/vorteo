// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphRunDetail, GraphRunNode } from "@getpaseo/protocol/graph-runs";
import { openStep, questionThreadOf, stepPress, useRunPlace, type RunPlace } from "./step-press";

const openRunQuestion = vi.hoisted(() => vi.fn());
const navigateToAgent = vi.hoisted(() => vi.fn());

vi.mock("@/agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: [] }),
}));
vi.mock("./open-question", () => ({ openRunQuestion }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent }));

beforeEach(() => {
  openRunQuestion.mockReset();
  navigateToAgent.mockReset();
});

const needsInputNode: GraphRunNode = {
  id: "1.9",
  parentId: "1",
  kind: "step",
  name: "Your decision",
  state: "needs-input",
  needsInput: true,
  questionId: "q-42",
  threadId: "step-thread-1",
};

describe("graph run step press and question navigation", () => {
  it("resolves questionAgentId ahead of startedByAgentId and handles threadless runs", () => {
    expect(questionThreadOf({ questionAgentId: "lead-q", startedByAgentId: undefined })).toBe(
      "lead-q",
    );
    expect(questionThreadOf({ questionAgentId: "lead-q", startedByAgentId: "starter-1" })).toBe(
      "lead-q",
    );
    expect(questionThreadOf({ startedByAgentId: "starter-1" })).toBe("starter-1");
    expect(questionThreadOf({})).toBeUndefined();
  });

  it("opens a needsInput step in questionAgentId for a service-owned threadless run", () => {
    const run: GraphRunDetail = {
      runId: "run-svc-1",
      state: "needs-input",
      questionAgentId: "lead-q",
      nodes: [needsInputNode],
    };
    const { result } = renderHook(() => useRunPlace("host-1", run));
    expect(result.current.askedIn).toBe("lead-q");
    expect(stepPress(needsInputNode, result.current)).toEqual({ kind: "question" });
    expect(openStep(needsInputNode, result.current)).toBe(true);
    expect(openRunQuestion).toHaveBeenCalledWith({
      serverId: "host-1",
      agentId: "lead-q",
      questionId: "q-42",
    });
    expect(navigateToAgent).not.toHaveBeenCalled();
  });

  it("falls back to thread navigation when a threadless run has neither questionAgentId nor startedByAgentId", () => {
    const place: RunPlace = { serverId: "host-1", askedIn: undefined, profiles: [] };
    expect(stepPress(needsInputNode, place)).toEqual({
      kind: "thread",
      threadId: "step-thread-1",
    });
    expect(openStep(needsInputNode, place)).toBe(true);
    expect(openRunQuestion).not.toHaveBeenCalled();
    expect(navigateToAgent).toHaveBeenCalledWith({
      serverId: "host-1",
      agentId: "step-thread-1",
    });
  });
});
