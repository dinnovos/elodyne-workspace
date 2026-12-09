import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Person, TimelineFilters } from "./api";
import { activeFilterCount, FilterMenu, TYPE_GROUPS, toggleGroup } from "./FilterMenu";

const NO_FILTERS: TimelineFilters = { kinds: null, person: null, q: "" };
const ANA: Person = { id: "entity:ana", name: "Ana", is_self: true };
const LUIS: Person = { id: "entity:luis", name: "Luis", is_self: false };
const group = (key: string) => TYPE_GROUPS.find(g => g.key === key)!;

function show(filters: TimelineFilters = NO_FILTERS, people: Person[] = [ANA, LUIS]) {
  const setFilters = vi.fn();
  const view = render(<FilterMenu filters={filters} setFilters={setFilters} people={people} />);
  return { setFilters, ...view };
}
const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /Filtrar/ }));

describe("the filter helpers", () => {
  it("add a group to what is on, take it away, and fall back to everything when none is left", () => {
    expect(toggleGroup(null, group("decision"))).toEqual(["decision"]);
    expect(toggleGroup(["decision"], group("idea"))).toEqual(["decision", "idea"]);
    expect(toggleGroup(["decision", "idea"], group("idea"))).toEqual(["decision"]);
    expect(toggleGroup(["decision"], group("decision"))).toBeNull();
  });

  it("switch several kinds with one group", () => {
    expect(toggleGroup(null, group("task"))).toEqual(["task", "requirement"]);
    expect(toggleGroup(["task", "requirement", "idea"], group("task"))).toEqual(["idea"]);
  });

  it("count the groups on and the person", () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...NO_FILTERS, kinds: ["task", "requirement", "idea"], person: "entity:ana" })).toBe(3);
    // Half a group is not on: only one of its two kinds is in the filter.
    expect(activeFilterCount({ ...NO_FILTERS, kinds: ["task"] })).toBe(0);
  });
});

describe("the filter menu", () => {
  it("is closed until the button is pressed, and says how many filters are on", () => {
    show({ ...NO_FILTERS, kinds: ["decision"], person: "entity:ana" });
    expect(screen.queryByRole("group", { name: /Filtrar/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Filtrar/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByLabelText("2 activos").textContent).toBe("2");
    openMenu();
    screen.getByRole("group", { name: /Filtrar/ });
    expect(screen.getByRole("button", { name: /Filtrar/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("shows which options are on, and sends the new kinds or person when one is clicked", () => {
    const { setFilters } = show({ ...NO_FILTERS, kinds: ["decision"] });
    openMenu();
    expect(screen.getByRole("button", { name: "Decisiones" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Ideas" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Ideas" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, kinds: ["decision", "idea"] });
    fireEvent.click(screen.getByRole("button", { name: "Ana (yo)" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, kinds: ["decision"], person: "entity:ana" });
    fireEvent.click(screen.getByRole("button", { name: "Luis" }));
    expect(setFilters).toHaveBeenLastCalledWith({ ...NO_FILTERS, kinds: ["decision"], person: "entity:luis" });
  });

  it("clears the person with 'all people' and everything with 'Quitar filtros', keeping the search text", () => {
    const { setFilters } = show({ kinds: ["idea"], person: "entity:ana", q: "zona" });
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: "Todas las personas" }));
    expect(setFilters).toHaveBeenLastCalledWith({ kinds: ["idea"], person: null, q: "zona" });
    fireEvent.click(screen.getByRole("button", { name: "Quitar filtros" }));
    expect(setFilters).toHaveBeenLastCalledWith({ kinds: null, person: null, q: "zona" });
  });

  it("offers no 'Quitar filtros' when nothing is filtered, and no people when there are none", () => {
    show(NO_FILTERS, []);
    openMenu();
    expect(screen.queryByRole("button", { name: "Quitar filtros" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Todas las personas" })).toBeNull();
  });

  it("closes with Escape and gives the focus back to the button", () => {
    show();
    openMenu();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("group", { name: /Filtrar/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Filtrar/ }));
  });

  it("closes when the focus leaves it by keyboard, but not while it moves inside", () => {
    render(<><FilterMenu filters={NO_FILTERS} setFilters={vi.fn()} people={[ANA]} /><button type="button">fuera</button></>);
    openMenu();
    const idea = screen.getByRole("button", { name: "Ideas" });
    fireEvent.blur(screen.getByRole("button", { name: "Decisiones" }), { relatedTarget: idea });
    screen.getByRole("group", { name: /Filtrar/ });
    fireEvent.blur(idea, { relatedTarget: screen.getByRole("button", { name: "fuera" }) });
    expect(screen.queryByRole("group", { name: /Filtrar/ })).toBeNull();
  });

  it("closes when the person clicks anywhere else, but not inside", () => {
    show();
    openMenu();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Ideas" }));
    screen.getByRole("group", { name: /Filtrar/ });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group", { name: /Filtrar/ })).toBeNull();
  });
});
