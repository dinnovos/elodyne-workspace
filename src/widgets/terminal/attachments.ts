// Attaching files to Claude from the terminal: what is typed at the prompt for them, and how a pasted
// image gets a file to point at. Claude Code reads a file it is given by path, so what the terminal
// types is the path, between double quotes (a path may hold spaces), never Enter.
//
// The path can come from anywhere (a file called `a$(calc).png` is possible), and the line may land at
// a bare shell prompt where Enter would run it. Inside double quotes a shell still acts on `$`, a
// backtick, `%`, `!` and the quote itself, and a terminal on control characters, so a path with any of
// them is not typed (the person is told to rename the file). Everything else is inert there.

import { apiPostBinary, HttpError } from "../../lib/api/client";

/** Most files typed at once: a folder dropped by mistake does not fill the prompt. */
export const MAX_ATTACHMENTS_AT_ONCE = 10;
/** Longest path typed (Windows allows 32,767; nobody needs that at a prompt). */
export const MAX_PATH_CHARS = 1024;

/** Controls, invisible and bidirectional marks, line breaks, and what a shell expands inside quotes. */
// PowerShell reads the typographic double quotes (U+201C to U+201F) as the plain one.
const UNSAFE_IN_QUOTES = /[\p{C}\p{Zl}\p{Zp}$`"%!\u201C-\u201F]/u;
/** A trailing backslash would escape the closing quote in bash. */
const ENDS_WITH_BACKSLASH = /\\$/;

export interface AttachmentLine {
  /** What to type: the quoted paths and a space after them; empty when none can be typed. */
  text: string;
  /** How many paths are in `text`. */
  typed: number;
  /** Paths left out because a shell could act on them, or because they are too long. */
  refused: string[];
  /** More paths came than `MAX_ATTACHMENTS_AT_ONCE`. */
  tooMany: boolean;
}

export function attachmentLine(paths: readonly string[]): AttachmentLine {
  const refused: string[] = [];
  const quoted: string[] = [];
  for (const path of paths.slice(0, MAX_ATTACHMENTS_AT_ONCE)) {
    if (path === "" || path.length > MAX_PATH_CHARS || UNSAFE_IN_QUOTES.test(path) || ENDS_WITH_BACKSLASH.test(path)) refused.push(path);
    else quoted.push(`"${path}"`);
  }
  return {
    text: quoted.length > 0 ? `${quoted.join(" ")} ` : "",
    typed: quoted.length,
    refused,
    tooMany: paths.length > MAX_ATTACHMENTS_AT_ONCE,
  };
}

/** The last part of a path, to name a file to the person without showing its whole location. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function isImage(file: Pick<File, "type">): boolean {
  return file.type.startsWith("image/");
}

/** Keeps a pasted image for the terminal and gives back where it is (the server decides the name). */
export async function uploadAttachment(terminalKey: string, image: Blob): Promise<string> {
  try {
    const saved = await apiPostBinary<{ path: string }>(
      `/api/v1/terminal/sessions/${encodeURIComponent(terminalKey)}/attachments`,
      image,
      image.type || "application/octet-stream",
    );
    return saved.path;
  } catch (e) {
    throw new Error(uploadFailure(e));
  }
}

/** What went wrong with an upload, in words for the person (the server's own text is not shown). */
export function uploadFailure(error: unknown): string {
  if (!(error instanceof HttpError)) return "No se pudo guardar la imagen: Elodyne no responde.";
  switch (error.status) {
    case 404: return "La terminal ya no existe: no se pudo guardar la imagen.";
    case 413: return "La imagen es demasiado grande (el máximo es 10 MB).";
    case 415: return "Solo se pueden adjuntar imágenes PNG, JPEG, GIF o WebP.";
    case 429: return "Esta terminal ya tiene demasiados adjuntos (100). Ciérrala para vaciarlos.";
    default: return "No se pudo guardar la imagen.";
  }
}
