import { describe, expect, it } from "vitest";
import { entity, graphOf } from "../fixtures";
import { newNodes, searchNodes, SEARCH_LIMIT, tourOrder } from "./explore";
import { indexGraph } from "./model";

const nodes = [
  entity("c", "Usar pesos configurables", null, { kind: "decision" }),
  entity("t", "Revisar los pesos del cálculo", null, { kind: "task" }),
  entity("e", "El cálculo devuelve NaN", null, { kind: "error" }),
  entity("p", "Ana Ríos", null, { kind: "person" }),
  entity("i", "Idea: mostrar la traza", null, { kind: "idea" }),
];
const index = indexGraph(graphOf(nodes, [["c", "t"], ["c", "e"], ["t", "p"], ["e", "i"]]));
const titles = (found: { title: string }[]) => found.map(f => f.title);

describe("searchNodes", () => {
  it("finds a title without caring for case or accents", () => {
    expect(titles(searchNodes(index, "CALCULO"))).toEqual(["Revisar los pesos del cálculo", "El cálculo devuelve NaN"]);
    expect(titles(searchNodes(index, "ríos"))).toEqual(["Ana Ríos"]);
  });

  it("asks for every word, in any order", () => {
    expect(titles(searchNodes(index, "calculo pesos"))).toEqual(["Revisar los pesos del cálculo"]);
    expect(searchNodes(index, "pesos zanahoria")).toEqual([]);
  });

  it("puts a title that starts with the first word before one that only has it inside, and that before a part of a word", () => {
    const some = [
      entity("a", "Mover cálculo al servidor", null),
      entity("b", "Precálculo de pesos", null),
      entity("c", "Cálculo de pesos", null),
    ];
    expect(titles(searchNodes(indexGraph(graphOf(some, [])), "calculo"))).toEqual(["Cálculo de pesos", "Mover cálculo al servidor", "Precálculo de pesos"]);
  });

  it("also finds by kind", () => {
    expect(titles(searchNodes(index, "error"))).toEqual(["El cálculo devuelve NaN"]);
  });

  it("offers nothing for an empty or blank search", () => {
    expect(searchNodes(index, "")).toEqual([]);
    expect(searchNodes(index, "   ")).toEqual([]);
  });

  it("offers a few, not all", () => {
    const many = Array.from({ length: SEARCH_LIMIT + 5 }, (_, i) => entity(`n${i}`, `Nodo ${i}`, null));
    expect(searchNodes(indexGraph(graphOf(many, [])), "nodo")).toHaveLength(SEARCH_LIMIT);
  });
});

describe("tourOrder", () => {
  const everyone = new Set(nodes.map(n => n.id));

  it("starts at the centre and goes outwards hop by hop", () => {
    expect(tourOrder(index, "entity:c", everyone)).toEqual(["entity:c", "entity:t", "entity:e", "entity:p", "entity:i"]);
  });

  it("starts from where it is asked to, not from the first node", () => {
    expect(tourOrder(index, "entity:p", everyone)[0]).toBe("entity:p");
  });

  it("leaves out what the filters hide", () => {
    const shown = new Set(["entity:c", "entity:e", "entity:i"]);
    expect(tourOrder(index, "entity:c", shown)).toEqual(["entity:c", "entity:e", "entity:i"]);
  });

  it("still visits a node that nothing connects to, last", () => {
    const lone = [...nodes, entity("z", "Suelto", null)];
    const loneIndex = indexGraph(graphOf(lone, [["c", "t"]]));
    const all = new Set(lone.map(n => n.id));
    const order = tourOrder(loneIndex, "entity:c", all);
    expect(order[order.length - 1]).toBe("entity:z");
    expect(order).toHaveLength(lone.length);
  });
});

describe("newNodes", () => {
  const before = indexGraph(graphOf(nodes.slice(0, 3), [["c", "t"], ["c", "e"]]));

  it("lists what was not there in the last reading", () => {
    expect(newNodes(before, index)).toEqual(["entity:p", "entity:i"]);
  });

  it("is empty at the first reading, and when the centre is another", () => {
    expect(newNodes(null, index)).toEqual([]);
    const other = indexGraph(graphOf([nodes[1], ...nodes.filter(n => n !== nodes[1])], [["t", "c"]]));
    expect(newNodes(before, other)).toEqual([]);
  });

  it("is empty when nothing arrived", () => {
    expect(newNodes(index, index)).toEqual([]);
  });
});
