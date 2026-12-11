// The intake hook on its own: what happens when two drops arrive together and when the conversation
// changes in the middle of a batch. The network is a mock; uploads are held open by hand.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async importOriginal => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, uploadSource: vi.fn() };
});
vi.mock("./desktopFiles", () => ({ readDroppedFile: vi.fn() }));

import * as api from "./api";
import type { Entity } from "../history/api";
import { entity } from "../history/fixtures";
import { useSourceIntake } from "./useSourceIntake";

const uploadSource = vi.mocked(api.uploadSource);
const text = (name: string) => new File(["# Acta"], name, { type: "text/markdown" });
const saved = (id: string) => ({ entity: entity(id, id, null, { kind: "source" }), file: { root: "r", name: id, bytes: 1, hash: id } });

/** An upload that finishes when the test says so. */
function held() {
  let finish: () => void = () => {};
  const gate = new Promise<void>(resolve => { finish = resolve; });
  return { gate, finish: () => finish() };
}

beforeEach(() => vi.resetAllMocks());

describe("useSourceIntake", () => {
  const base = { projectId: "p1", rootId: "r", subtype: "document", maxBytes: 1024, onDone: vi.fn() };

  it("takes a second drop in the same moment as a refusal, not as another batch", async () => {
    const hold = held();
    uploadSource.mockImplementation(async () => { await hold.gate; return saved("entity:a") as never; });
    const { result } = renderHook(() => useSourceIntake(base));

    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.upload([text("a.md")]);
      second = result.current.upload([text("a.md")]);
    });
    hold.finish();
    await act(async () => { await Promise.all([first, second]); });

    expect(uploadSource).toHaveBeenCalledTimes(1);
  });

  it("links every file of a batch to the conversation the batch started with", async () => {
    const hold = held();
    uploadSource.mockImplementation(async (_p, _r, file) => {
      if (file.name === "a.md") await hold.gate;
      return saved(`entity:${file.name}`) as never;
    });
    const linkedToOne = vi.fn().mockResolvedValue(undefined);
    const linkedToTwo = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook((props: typeof base & { afterSaved: (s: Entity) => Promise<unknown> }) => useSourceIntake(props), {
      initialProps: { ...base, afterSaved: linkedToOne },
    });

    let batch: Promise<void> = Promise.resolve();
    act(() => { batch = result.current.upload([text("a.md"), text("b.md")]); });
    rerender({ ...base, afterSaved: linkedToTwo });
    hold.finish();
    await act(async () => { await batch; });

    expect(linkedToOne).toHaveBeenCalledTimes(2);
    expect(linkedToTwo).not.toHaveBeenCalled();
  });
});
