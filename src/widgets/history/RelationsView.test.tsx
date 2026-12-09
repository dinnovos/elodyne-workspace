import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const webgl = vi.hoisted(() => ({ available: true }));
vi.mock("./graph/webgl", () => ({ webglAvailable: () => webgl.available }));
const graphProps = vi.hoisted(() => ({ latest: null as null | { onUnavailable: () => void } }));
vi.mock("./RelationsGraph", () => ({
  RelationsGraph: (props: { onUnavailable: () => void }) => {
    graphProps.latest = props;
    return <div>el grafo</div>;
  },
}));
vi.mock("./Relations", () => ({ Relations: () => <div>la lista</div> }));

import { RelationsView } from "./RelationsView";

const noop = () => {};
const show = () => render(<RelationsView centerId="entity:c" trail={[]} onOpen={noop} onBack={noop} onShowInTimeline={noop} onOpenEntity={noop} />);

beforeEach(() => { webgl.available = true; graphProps.latest = null; });

describe("RelationsView", () => {
  it("shows the graph where the browser can draw it", async () => {
    show();
    expect(await screen.findByText("el grafo")).toBeTruthy();
    expect(screen.queryByText("la lista")).toBeNull();
  });

  it("shows the list, and says why, where it cannot", () => {
    webgl.available = false;
    show();
    expect(screen.getByText("la lista")).toBeTruthy();
    expect(screen.getByText(/no puede dibujar el grafo en 3D/)).toBeTruthy();
    expect(screen.queryByText("el grafo")).toBeNull();
  });

  it("changes to the list when the graph loses its graphics", async () => {
    show();
    await screen.findByText("el grafo");
    act(() => graphProps.latest?.onUnavailable());
    expect(screen.getByText("la lista")).toBeTruthy();
    expect(screen.queryByText("el grafo")).toBeNull();
  });
});
