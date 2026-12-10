import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const webgl = vi.hoisted(() => ({ available: true }));
vi.mock("./graph/webgl", () => ({ webglAvailable: () => webgl.available }));
interface GraphProps { mode: string; canUse3d: boolean; onModeChange: (mode: "2d" | "3d") => void; onUnavailable: () => void }
const graphProps = vi.hoisted(() => ({ latest: null as null | GraphProps }));
vi.mock("./RelationsGraph", () => ({
  RelationsGraph: (props: GraphProps) => {
    graphProps.latest = props;
    return <div>el grafo en {props.mode}</div>;
  },
}));

import { GRAPH_MODE_KEY } from "./graph/mode";
import { RelationsView } from "./RelationsView";

const noop = () => {};
const show = () => render(<RelationsView centerId="entity:c" onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} />);

beforeEach(() => { webgl.available = true; graphProps.latest = null; });
afterEach(() => localStorage.clear());

describe("RelationsView", () => {
  it("draws in 3D where the browser can, when nothing was chosen", async () => {
    show();
    expect(await screen.findByText("el grafo en 3d")).toBeTruthy();
    expect(graphProps.latest?.canUse3d).toBe(true);
  });

  it("draws flat, and cannot go to 3D, where the browser cannot draw it", async () => {
    webgl.available = false;
    show();
    expect(await screen.findByText("el grafo en 2d")).toBeTruthy();
    expect(graphProps.latest?.canUse3d).toBe(false);
  });

  it("remembers what the person chose, and opens the next time as it was", async () => {
    const first = show();
    await screen.findByText("el grafo en 3d");
    act(() => graphProps.latest?.onModeChange("2d"));
    expect(screen.getByText("el grafo en 2d")).toBeTruthy();
    expect(localStorage.getItem(GRAPH_MODE_KEY)).toBe("2d");
    first.unmount();
    show();
    expect(await screen.findByText("el grafo en 2d")).toBeTruthy();
  });

  it("goes flat when the graphics are taken away, without forgetting the choice", async () => {
    localStorage.setItem(GRAPH_MODE_KEY, "3d");
    show();
    await screen.findByText("el grafo en 3d");
    act(() => graphProps.latest?.onUnavailable());
    expect(screen.getByText("el grafo en 2d")).toBeTruthy();
    expect(graphProps.latest?.canUse3d).toBe(false);
    expect(localStorage.getItem(GRAPH_MODE_KEY)).toBe("3d");
  });
});
