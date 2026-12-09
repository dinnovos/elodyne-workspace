// The terminals on screen, by widget id, and what each can be asked to type at its prompt. The
// History widget uses it to take an item up in a terminal of the same desktop; a terminal is only
// here while its widget is mounted (hiding it on another desktop removes it).

type Typer = (text: string) => boolean;

const typers = new Map<string, Typer>();

/** Makes a terminal reachable; the returned function takes it away again. */
export function registerTerminalTyper(id: string, typer: Typer): () => void {
  typers.set(id, typer);
  return () => {
    // A newer registration of the same id (a remount) is not removed by the old one's cleanup.
    if (typers.get(id) === typer) typers.delete(id);
  };
}

export function hasTerminalTyper(id: string): boolean {
  return typers.has(id);
}

/** Types at the terminal's prompt (never submits); false when it is gone or not connected. */
export function typeInTerminal(id: string, text: string): boolean {
  return typers.get(id)?.(text) ?? false;
}
