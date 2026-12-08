// Where a search matched inside a piece of text, so the match can be drawn marked. The server finds
// words without caring about accents or case; this does the same, so what is marked is what matched.

export interface Piece {
  text: string;
  match: boolean;
}

function fold(char: string): string {
  return char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** `text` cut into pieces, the ones that are a word of `query` marked. */
export function markMatches(text: string, query: string): Piece[] {
  const chars = [...text];
  let folded = "";
  /** For every character of `folded`, the character of `text` it came from. */
  const origin: number[] = [];
  chars.forEach((char, at) => {
    for (const unit of fold(char)) {
      folded += unit;
      origin.push(at);
    }
  });

  const marked = new Array<boolean>(chars.length).fill(false);
  for (const word of new Set(query.split(/\s+/).map(w => [...w].map(fold).join("")).filter(Boolean))) {
    for (let from = folded.indexOf(word); from !== -1; from = folded.indexOf(word, from + word.length)) {
      for (let i = from; i < from + word.length; i++) marked[origin[i]] = true;
    }
  }

  const pieces: Piece[] = [];
  chars.forEach((char, at) => {
    const last = pieces[pieces.length - 1];
    if (last && last.match === marked[at]) last.text += char;
    else pieces.push({ text: char, match: marked[at] });
  });
  return pieces;
}
