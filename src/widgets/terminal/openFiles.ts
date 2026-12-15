// The files open as tabs over the terminal, and how a file is told to the person. Pure.

import { codeLanguageOf } from "./codeFiles";

export type FileKind = "markdown" | "text" | "code" | "image" | "pdf";

/** A file of the project: its folder and where it is inside it. */
export interface FileRef {
  root: string;
  path: string;
}

/** The terminal's own tab; any other tab is a file, named by `fileKey`. */
export const TERMINAL_TAB = "terminal";
/** Files open at once in one widget. */
export const MAX_OPEN_FILES = 8;

const MARKDOWN_EXTENSIONS = ["md", "markdown"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"];

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** What the viewer shows a file as, from its name; `null` when it cannot show it. */
export function kindOfFile(path: string): FileKind | null {
  const dot = fileName(path).lastIndexOf(".");
  const extension = dot < 0 ? "" : fileName(path).slice(dot + 1).toLowerCase();
  if (MARKDOWN_EXTENSIONS.includes(extension)) return "markdown";
  if (extension === "txt") return "text";
  if (codeLanguageOf(path) !== null) return "code";
  if (IMAGE_EXTENSIONS.includes(extension)) return "image";
  if (extension === "pdf") return "pdf";
  return null;
}

export function fileKey(file: FileRef): string {
  return `${file.root}:${file.path}`;
}

/** Opens a file as a tab (one already open is just brought forward); refuses past `MAX_OPEN_FILES`. */
export function openFile(open: readonly FileRef[], file: FileRef): { open: FileRef[]; ok: boolean } {
  if (open.some(f => fileKey(f) === fileKey(file))) return { open: [...open], ok: true };
  if (open.length >= MAX_OPEN_FILES) return { open: [...open], ok: false };
  return { open: [...open, file], ok: true };
}

/** Closes a tab; when it was the one on screen, the one to its left comes forward (or the terminal). */
export function closeFile(open: readonly FileRef[], key: string, active: string): { open: FileRef[]; active: string } {
  const at = open.findIndex(f => fileKey(f) === key);
  if (at < 0) return { open: [...open], active };
  const rest = open.filter((_, i) => i !== at);
  if (active !== key) return { open: rest, active };
  return { open: rest, active: at > 0 ? fileKey(open[at - 1]) : TERMINAL_TAB };
}

/** Why a file could not be read, from the server's status, in words for the person. */
export function problemOfStatus(status: number | undefined): string {
  switch (status) {
    case 404: return "El archivo ya no está.";
    case 400:
    case 403: return "Este archivo no está dentro de las carpetas del proyecto.";
    case 413: return "El archivo es demasiado grande para mostrarlo.";
    case 415: return "Este archivo no se puede mostrar: o es de un tipo que todavía no se muestra, o no contiene lo que dice su nombre (los textos deben ser UTF-8).";
    case 422: return "Eso no es un archivo.";
    default: return "No pude leer el archivo.";
  }
}
