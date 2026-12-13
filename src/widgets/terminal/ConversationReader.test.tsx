import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./transcriptApi", async importOriginal => {
  const real = await importOriginal<typeof import("./transcriptApi")>();
  return { ...real, fetchMessages: vi.fn(), searchMessages: vi.fn() };
});
vi.mock("./SelectionToolbar", () => ({
  SelectionToolbar: (props: { text: string; session?: string | null; seq?: number | null; onDismiss: () => void }) => (
    <div data-testid="toolbar" data-session={props.session} data-seq={props.seq ?? ""}>{props.text}<button onClick={props.onDismiss}>cerrar</button></div>
  ),
}));

import { entity } from "../history/fixtures";
import { advance, flush } from "../history/testing";
import { SEARCH_DEBOUNCE_MS } from "./ReaderSearch";
import * as api from "./transcriptApi";
import { ConversationReader, FONT_DEFAULT_PX, FONT_MAX_PX, FONT_STORAGE_KEY, entriesOf, mergeMessages } from "./ConversationReader";

const fetchMessages = vi.mocked(api.fetchMessages);
const searchMessages = vi.mocked(api.searchMessages);
const conversation = { session_id: "s", entity_id: "entity:a", title: "T" };

let seq = 0;
function message(over: Partial<api.Message>): api.Message {
  return { seq: seq++, id: `m${seq}`, role: "assistant", kind: "message", text: "texto", at: "2026-12-06T15:30:00Z", cut: false, ...over };
}
const page = (items: api.Message[], over: Partial<api.MessagePage> = {}): api.MessagePage =>
  ({ items, total: items.length, page: 0, pages: 1, page_size: 40, copy: { state: "ready" }, ...over });

beforeEach(() => {
  vi.useFakeTimers();
  seq = 0;
  window.localStorage.clear();
  fetchMessages.mockReset().mockResolvedValue(page([message({ text: "hola" })]));
  searchMessages.mockReset();
});

async function open() {
  render(<ConversationReader projectId="p1" conversation={conversation} />);
  await flush();
}

describe("what the conversation is drawn as", () => {
  it("puts what the person wrote in a bubble and Claude's words as a document, with the day between", () => {
    const entries = entriesOf([
      message({ role: "user", text: "uno", at: "2026-12-05T15:00:00Z" }),
      message({ text: "dos", at: "2026-12-05T15:01:00Z" }),
      message({ text: "tres", at: "2026-12-05T15:02:00Z" }),
      message({ role: "user", text: "cuatro", at: "2026-12-06T15:00:00Z" }),
    ]);
    expect(entries.map(e => e.type)).toEqual(["day", "message", "message", "message", "day", "message"]);
    const headers = entries.filter(e => e.type === "message").map(e => e.type === "message" && e.header);
    expect(headers, "a header only when the speaker changes").toEqual([true, true, false, true]);
  });

  it("shows bubbles, a header per speaker and the time", async () => {
    fetchMessages.mockResolvedValue(page([
      message({ role: "user", text: "pregunta" }),
      message({ text: "respuesta" }),
    ]));
    await open();
    expect(screen.getByText("pregunta").closest(".rd-user")).not.toBeNull();
    expect(screen.getByText("respuesta").closest(".rd-claude")).not.toBeNull();
    const heads = [...document.querySelectorAll(".rd-who")].map(h => h.textContent);
    expect(heads).toEqual(["Tú10:30", "Claude10:30"]);
    vi.useRealTimers();
  });

  it("folds what Claude did into one line that opens to show it, and marks where it compacted", async () => {
    fetchMessages.mockResolvedValue(page([
      message({ kind: "action", text: "Read · a.razor\nRead · b.razor\nEdit · a.razor\nBash" }),
      message({ kind: "compact", role: "user", text: "This session is being continued" }),
    ]));
    await open();
    const actions = document.querySelector(".rd-actions") as HTMLDetailsElement;
    expect(actions.open).toBe(false);
    expect(actions.querySelector("summary")?.textContent).toBe("4 acciones · Read ×2, Edit, Bash");
    expect(within(actions).getAllByRole("listitem")).toHaveLength(4);
    screen.getByText(/Claude compactó la conversación aquí/);
    expect((document.querySelector(".rd-compact") as HTMLDetailsElement).open).toBe(false);
    vi.useRealTimers();
  });

  it("draws markdown but never runs what the text carries", async () => {
    fetchMessages.mockResolvedValue(page([message({
      text: ["| a | b |", "|---|---|", "| 1 | 2 |", "", "[click](javascript:alert(1)) ![pic](http://x/y.png) <img src=x onerror=alert(1)>"].join("\n"),
    })]));
    await open();
    expect(document.querySelector("table")).not.toBeNull();
    expect(document.querySelector("a")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("click").tagName).toBe("SPAN");
    vi.useRealTimers();
  });

  it("copies a code block as it is", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fetchMessages.mockResolvedValue(page([message({ text: "```ts\nconst a = 1;\nconst b = 2;\n```" })]));
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Copiar código" }));
    await flush();
    expect(writeText).toHaveBeenCalledWith("const a = 1;\nconst b = 2;");
    screen.getByRole("button", { name: "Copiado" });
    vi.useRealTimers();
  });
});

describe("reading comfortably", () => {
  it("changes the size of the letters, within limits, and remembers it", async () => {
    await open();
    const root = document.querySelector(".rd-root") as HTMLElement;
    expect(root.style.getPropertyValue("--rd-font")).toBe(`${FONT_DEFAULT_PX}px`);
    fireEvent.click(screen.getByRole("button", { name: "Letra más grande" }));
    expect(root.style.getPropertyValue("--rd-font")).toBe(`${FONT_DEFAULT_PX + 1}px`);
    expect(window.localStorage.getItem(FONT_STORAGE_KEY)).toBe(String(FONT_DEFAULT_PX + 1));
    for (let i = 0; i < 20; i++) fireEvent.click(screen.getByRole("button", { name: "Letra más grande" }));
    expect(root.style.getPropertyValue("--rd-font")).toBe(`${FONT_MAX_PX}px`);
    expect((screen.getByRole("button", { name: "Letra más grande" }) as HTMLButtonElement).disabled).toBe(true);
    vi.useRealTimers();
  });

  it("starts from the size it remembers", async () => {
    window.localStorage.setItem(FONT_STORAGE_KEY, "17");
    await open();
    expect((document.querySelector(".rd-root") as HTMLElement).style.getPropertyValue("--rd-font")).toBe("17px");
    vi.useRealTimers();
  });

  it("offers to keep a piece of text that was selected in it, tied to this conversation", async () => {
    await open();
    const target = screen.getByText("hola");
    const range = document.createRange();
    range.selectNodeContents(target);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(target, { clientX: 50, clientY: 60 });
    const toolbar = screen.getByTestId("toolbar");
    expect(toolbar.textContent).toContain("hola");
    expect(toolbar.getAttribute("data-session")).toBe("s");
    fireEvent.click(screen.getByRole("button", { name: "cerrar" }));
    expect(screen.queryByTestId("toolbar")).toBeNull();
    vi.useRealTimers();
  });

  it("tells the toolbar which message the selection starts in", async () => {
    fetchMessages.mockResolvedValue(page([message({ seq: 3, text: "primero" }), message({ seq: 4, text: "segundo" })]));
    await open();
    const target = screen.getByText("segundo");
    const range = document.createRange();
    range.selectNodeContents(target);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(target, { clientX: 50, clientY: 60 });
    expect(screen.getByTestId("toolbar").getAttribute("data-seq")).toBe("4");
    vi.useRealTimers();
  });

  it("ignores a selection that started outside the conversation", async () => {
    await open();
    const outside = screen.getByText(/entradas/);
    const range = document.createRange();
    range.selectNodeContents(outside);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(screen.getByText("hola"));
    expect(screen.queryByTestId("toolbar")).toBeNull();
    vi.useRealTimers();
  });

  it("ignores a click that selected nothing", async () => {
    await open();
    window.getSelection()?.removeAllRanges();
    fireEvent.mouseUp(screen.getByText("hola"));
    expect(screen.queryByTestId("toolbar")).toBeNull();
    vi.useRealTimers();
  });
});

describe("putting together what was loaded", () => {
  it("keeps the same list, and the same messages, when nothing changed", () => {
    const a = message({ seq: 0 }), b = message({ seq: 1 });
    const known = [a, b];
    expect(mergeMessages(known, [{ ...a }, { ...b }])).toBe(known);
    const grown = { ...b, text: "texto que siguió" };
    const merged = mergeMessages(known, [grown, message({ seq: 2 })]);
    expect(merged.map(m => m.seq)).toEqual([0, 1, 2]);
    expect(merged[0]).toBe(a);
    expect(merged[1]).toBe(grown);
  });
});

describe("a conversation of many pages", () => {
  it("says how far the copy of a long conversation has got while it is still being read", async () => {
    fetchMessages.mockResolvedValue(page([message({})], { copy: { state: "copying", done: 250, total: 1000 } }));
    await open();
    screen.getByText(/Copiando la conversación · 25 %/);
    vi.useRealTimers();
  });

  it("opens at the end and, from the top, brings the earlier messages without moving what is on screen", async () => {
    fetchMessages.mockImplementation(async (_p, _s, wanted) => {
      const at = wanted ?? 2;
      return page([message({ seq: at * 40, text: `texto de la página ${at + 1}` })], { page: at, pages: 3, total: 120 });
    });
    await open();
    expect(fetchMessages).toHaveBeenLastCalledWith("p1", "s");
    screen.getByText("texto de la página 3");
    expect(screen.queryByText("Inicio de la conversación")).toBeNull();

    // Each child of the list is 100 px tall, so putting things above it must move the scroll by as much.
    const list = document.querySelector(".rd-list") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => list.children.length * 100 });
    list.scrollTop = 0;
    const before = list.children.length;
    fireEvent.click(screen.getByRole("button", { name: "Ver mensajes anteriores" }));
    await flush();
    expect(fetchMessages).toHaveBeenLastCalledWith("p1", "s", 1);
    const texts = [...list.querySelectorAll(".rd-message .tb-md")].map(m => m.textContent);
    expect(texts).toEqual(["texto de la página 2", "texto de la página 3"]);
    expect(list.scrollTop).toBe((list.children.length - before) * 100);

    fireEvent.click(screen.getByRole("button", { name: "Ver mensajes anteriores" }));
    await flush();
    expect(fetchMessages).toHaveBeenLastCalledWith("p1", "s", 0);
    screen.getByText("Inicio de la conversación");
    expect(screen.queryByRole("button", { name: "Ver mensajes anteriores" })).toBeNull();
    vi.useRealTimers();
  });

  it("says when the earlier messages could not be brought, and can try again", async () => {
    fetchMessages.mockImplementation(async (_p, _s, wanted) => {
      if (wanted === 0) throw new Error("sin red");
      return page([message({ seq: 40, text: "última" })], { page: 1, pages: 2, total: 41 });
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Ver mensajes anteriores" }));
    await flush();
    screen.getByText(/No pude traer los mensajes anteriores: sin red/);
    expect((screen.getByRole("button", { name: "Ver mensajes anteriores" }) as HTMLButtonElement).disabled).toBe(false);
    vi.useRealTimers();
  });

  it("fills in what Claude added past the end of the page it was showing", async () => {
    fetchMessages.mockResolvedValue(page([message({ seq: 38, text: "antes" })], { page: 0, pages: 1, total: 39 }));
    await open();
    fetchMessages.mockImplementation(async (_p, _s, wanted) => (wanted === 0
      ? page([message({ seq: 38, text: "antes" }), message({ seq: 39, text: "el que faltaba" })], { page: 0, pages: 2, total: 41 })
      : page([message({ seq: 40, text: "el más nuevo" })], { page: 1, pages: 2, total: 41 })));
    await advance(3100);
    expect(fetchMessages).toHaveBeenCalledWith("p1", "s", 0);
    const texts = [...document.querySelectorAll(".rd-message .tb-md")].map(m => m.textContent);
    expect(texts).toEqual(["antes", "el que faltaba", "el más nuevo"]);
    vi.useRealTimers();
  });

  it("offers to go back to the end, counting what arrived while the person read above", async () => {
    fetchMessages.mockResolvedValue(page([message({ seq: 0, text: "uno" })]));
    await open();
    const list = document.querySelector(".rd-list") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => 1000 });
    Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 200 });
    expect(screen.queryByRole("button", { name: /Ir al final/ })).toBeNull();
    list.scrollTop = 0;
    fireEvent.scroll(list);
    screen.getByRole("button", { name: "Ir al final" });
    fetchMessages.mockResolvedValue(page([message({ seq: 0, text: "uno" }), message({ seq: 1, text: "dos" })], { total: 2 }));
    await advance(3100);
    expect(list.scrollTop).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Ir al final · 1 nuevos" }));
    expect(list.scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: /Ir al final/ })).toBeNull();
    vi.useRealTimers();
  });

  it("picks up new messages while it is open", async () => {
    await open();
    fetchMessages.mockResolvedValue(page([message({ text: "hola" }), message({ text: "Respuesta nueva" })]));
    await advance(3100);
    screen.getByText("Respuesta nueva");
    vi.useRealTimers();
  });

  it("says there is nothing yet, and shows an error instead of an empty box", async () => {
    fetchMessages.mockResolvedValue(page([]));
    await open();
    screen.getByText("Esta conversación todavía no tiene mensajes.");
    vi.useRealTimers();
  });
});

describe("searching the conversation", () => {
  const PAGE = 40;
  const PAGES = 3;
  /** A conversation of three pages whose messages say what their number is. */
  const pageOf = (n: number): api.MessagePage => ({
    items: Array.from({ length: PAGE }, (_, i) => message({ seq: n * PAGE + i, id: `m${n * PAGE + i}`, text: `mensaje ${n * PAGE + i}`, at: "2026-12-06T15:30:00Z" })),
    total: PAGE * PAGES, page: n, pages: PAGES, page_size: PAGE, copy: { state: "ready" },
  });
  const hit = (seq: number, snippet = `mensaje ${seq}`): api.MessageHit =>
    ({ seq, id: `m${seq}`, role: "assistant", at: "2026-12-06T15:30:00Z", snippet, page: Math.floor(seq / PAGE) });

  beforeEach(() => {
    fetchMessages.mockImplementation(async (_project, _session, n) => pageOf(n ?? PAGES - 1));
    Element.prototype.scrollIntoView = vi.fn();
  });

  async function search(text: string, results: api.MessageHit[], truncated = false) {
    searchMessages.mockResolvedValue({ items: results, truncated });
    fireEvent.change(screen.getByLabelText("Buscar en la conversación"), { target: { value: text } });
    await advance(SEARCH_DEBOUNCE_MS);
  }

  it("lists the messages that have the words, with the words marked, and says when there were more", async () => {
    await open();
    await search("MENSAJE", [hit(100, "un mensaje largo"), hit(5)], true);
    expect(searchMessages).toHaveBeenCalledWith("p1", "s", "MENSAJE");
    expect(screen.getAllByRole("button", { name: /mensaje/i }).filter(b => b.className === "rd-found")).toHaveLength(2);
    expect([...document.querySelectorAll(".rd-found mark")].map(m => m.textContent)).toEqual(["mensaje", "mensaje"]);
    screen.getByText(/2 resultados · los más relevantes/);
    vi.useRealTimers();
  });

  it("asks nothing for a single character, and says so when nothing matches", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Buscar en la conversación"), { target: { value: "a" } });
    await advance(SEARCH_DEBOUNCE_MS);
    expect(searchMessages).not.toHaveBeenCalled();
    await search("zzz", []);
    screen.getByText("Ningún mensaje tiene «zzz».");
    vi.useRealTimers();
  });

  it("takes the reader to a message that is already there and marks it", async () => {
    await open();
    await search("mensaje", [hit(100)]);
    fireEvent.click(document.querySelector(".rd-found") as HTMLElement);
    await flush();
    const target = document.querySelector('[data-seq="100"]') as HTMLElement;
    expect(target.classList.contains("rd-hit")).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(document.querySelector(".rd-results")).toBeNull();
    expect(document.querySelector(".rd-detached")).toBeNull();
    vi.useRealTimers();
  });

  it("loads the page of a far message and its neighbours, stays there while Claude writes, and goes back to the end", async () => {
    await open();
    await search("mensaje", [hit(5)]);
    fetchMessages.mockClear();
    fireEvent.click(document.querySelector(".rd-found") as HTMLElement);
    await flush();
    expect(fetchMessages.mock.calls.map(c => c[2]).sort()).toEqual([0, 1]);
    expect(document.querySelector('[data-seq="5"]')?.classList.contains("rd-hit")).toBe(true);
    expect(document.querySelector('[data-seq="100"]')).toBeNull();
    screen.getByText("Estás en un punto anterior de la conversación.");

    await advance(10_000); // the poll runs: it must not drag the reader back to the end
    expect(document.querySelector('[data-seq="5"]')).not.toBeNull();
    expect(document.querySelector('[data-seq="100"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ir al final" }));
    await flush();
    expect(document.querySelector('[data-seq="100"]')).not.toBeNull();
    expect(document.querySelector('[data-seq="5"]')).toBeNull();
    expect(document.querySelector(".rd-detached")).toBeNull();
    vi.useRealTimers();
  });

  it("goes on to what came after, and stops being apart once it reaches the end", async () => {
    await open();
    await search("mensaje", [hit(5)]);
    fireEvent.click(document.querySelector(".rd-found") as HTMLElement);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Ver mensajes siguientes" }));
    await flush();
    expect(document.querySelector('[data-seq="100"]')).not.toBeNull();
    expect(document.querySelector(".rd-detached")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ver mensajes siguientes" })).toBeNull();
    vi.useRealTimers();
  });

  it("puts the cursor in the search box when it is asked for, once the conversation has arrived, and not again on its own", async () => {
    const view = render(<ConversationReader projectId="p1" conversation={conversation} focusSearch={1} />);
    await flush();
    const input = screen.getByLabelText("Buscar en la conversación");
    expect(document.activeElement).toBe(input);
    (input as HTMLInputElement).blur();
    await advance(10_000); // the poll runs again
    expect(document.activeElement).not.toBe(input);
    view.rerender(<ConversationReader projectId="p1" conversation={conversation} focusSearch={2} />);
    expect(document.activeElement).toBe(input);
    vi.useRealTimers();
  });

  it("says why it could not go to a message", async () => {
    await open();
    await search("mensaje", [hit(5)]);
    fetchMessages.mockRejectedValue(new Error("sin red"));
    fireEvent.click(document.querySelector(".rd-found") as HTMLElement);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("No pude ir a ese mensaje: sin red");
    expect(document.querySelector(".rd-detached")).toBeNull();
    vi.useRealTimers();
  });

  it("Esc hides the results and then clears the search; Enter takes the first", async () => {
    await open();
    const input = screen.getByLabelText("Buscar en la conversación") as HTMLInputElement;
    await search("mensaje", [hit(100), hit(5)]);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".rd-results")).toBeNull();
    expect(input.value).toBe("mensaje");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    await search("mensaje", [hit(100), hit(5)]);
    fireEvent.keyDown(input, { key: "Enter" });
    await flush();
    expect(document.querySelector('[data-seq="100"]')?.classList.contains("rd-hit")).toBe(true);
    vi.useRealTimers();
  });
});

describe("going to where a saved item was said", () => {
  const PAGE = 40;
  const PAGES = 3;
  const pageOf = (n: number): api.MessagePage => ({
    items: Array.from({ length: PAGE }, (_, i) => message({ seq: n * PAGE + i, id: `m${n * PAGE + i}`, text: `mensaje ${n * PAGE + i}` })),
    total: PAGE * PAGES, page: n, pages: PAGES, page_size: PAGE, copy: { state: "ready" },
  });
  const hit = (n: number): api.MessageHit =>
    ({ seq: n, id: `m${n}`, role: "assistant", at: "2026-12-06T15:30:00Z", snippet: `mensaje ${n}`, page: Math.floor(n / PAGE) });

  beforeEach(() => {
    fetchMessages.mockImplementation(async (_project, _session, n) => pageOf(n ?? PAGES - 1));
    Element.prototype.scrollIntoView = vi.fn();
  });

  async function openAt(jumpTo: { seq?: number; quote?: string }) {
    const handled = vi.fn();
    render(<ConversationReader projectId="p1" conversation={conversation} jumpTo={jumpTo} onJumpHandled={handled} />);
    await flush();
    return handled;
  }

  it("goes straight to the message it kept the place of, without searching, and marks it", async () => {
    const handled = await openAt({ seq: 5 });
    expect(searchMessages).not.toHaveBeenCalled();
    expect(document.querySelector('[data-seq="5"]')?.classList.contains("rd-hit")).toBe(true);
    expect(handled).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("searches for the words an agent left, and goes to the first message that has them", async () => {
    searchMessages.mockResolvedValue({ items: [hit(100), hit(5)], truncated: false });
    await openAt({ quote: "vamos a usar puntaje ponderado" });
    expect(searchMessages).toHaveBeenCalledWith("p1", "s", "vamos a usar puntaje ponderado");
    expect(document.querySelector('[data-seq="100"]')?.classList.contains("rd-hit")).toBe(true);
    vi.useRealTimers();
  });

  it("says so when the words are nowhere in the conversation", async () => {
    searchMessages.mockResolvedValue({ items: [], truncated: false });
    await openAt({ quote: "algo que nadie dijo" });
    expect(screen.getByRole("alert").textContent).toContain("No encontré esas palabras");
    expect(document.querySelector(".rd-hit")).toBeNull();
    vi.useRealTimers();
  });

  it("falls back to the words when the place is beyond what the copy has, and says so when there are none", async () => {
    searchMessages.mockResolvedValue({ items: [hit(7)], truncated: false });
    await openAt({ seq: 500, quote: "vamos a usar puntaje ponderado" });
    expect(document.querySelector('[data-seq="7"]')?.classList.contains("rd-hit")).toBe(true);
    vi.useRealTimers();
  });

  it("says why when the search for the words fails", async () => {
    searchMessages.mockRejectedValue(new Error("sin red"));
    await openAt({ quote: "vamos a usar puntaje ponderado" });
    expect(screen.getByRole("alert").textContent).toContain("No pude buscar el mensaje: sin red");
    vi.useRealTimers();
  });

  it("does not say the message is gone while the copy is still being made", async () => {
    fetchMessages.mockImplementation(async (_project, _session, n) => ({ ...pageOf(n ?? PAGES - 1), copy: { state: "copying", done: 1, total: 2 } }));
    await openAt({ seq: 500 });
    const message = screen.getByRole("alert").textContent ?? "";
    expect(message).toContain("todavía se está haciendo");
    expect(message).not.toContain("ya no está");
    vi.useRealTimers();
  });

  it("says the message is no longer in the copy when the place is beyond it and there are no words", async () => {
    await openAt({ seq: 500 });
    expect(screen.getByRole("alert").textContent).toContain("ya no está en la copia");
    vi.useRealTimers();
  });

  it("shows the pictures a message of the person names instead of their link, and none in Claude's", async () => {
    const matched = '"C:\\tmp\\shot.png"';
    const images = [{ n: 0, name: "shot.png", matched }];
    fetchMessages.mockResolvedValue(page([
      message({ role: "user", text: `mira ${matched} ya`, images }),
      message({ role: "assistant", text: `vi ${matched}`, images }),
    ]));
    vi.spyOn(api, "fetchMessageImage").mockResolvedValue(new Blob(["x"]));
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:fake" });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => undefined });
    await open();
    expect(screen.getAllByRole("button", { name: /Ver shot.png/ })).toHaveLength(1);
    expect(screen.queryByText(/C:\\tmp/, { selector: "article.rd-user *" })).toBeNull();
    expect(screen.getByText(/vi/, { selector: "article.rd-claude *" }).textContent).toContain(matched);
  });


  it("marks the messages something was saved from, and opens the item from the mark", async () => {
    const said = message({ role: "user", text: "decidimos usar puntaje ponderado" });
    const other = message({ text: "sin nada guardado" });
    fetchMessages.mockResolvedValue(page([said, other]));
    const decision = entity("d1", "Usar puntaje ponderado", null, { kind: "decision", origin: { kind: "conversation", quote: "usar puntaje ponderado" } });
    const onOpenItem = vi.fn();
    render(<ConversationReader projectId="p1" conversation={conversation} saved={[decision]} onOpenItem={onOpenItem} />);
    await flush();
    const marks = screen.getAllByRole("group", { name: "Guardado a partir de este mensaje" });
    expect(marks).toHaveLength(1);
    expect(marks[0].closest("article")?.getAttribute("data-seq")).toBe(String(said.seq));
    fireEvent.click(within(marks[0]).getByRole("button", { name: /Usar puntaje ponderado/ }));
    expect(onOpenItem).toHaveBeenCalledWith(decision);
  });

});
