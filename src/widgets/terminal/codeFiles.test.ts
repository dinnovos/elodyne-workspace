import { describe, expect, it } from "vitest";
import projectFilesSource from "../../../elodyne-core/src/project_files.rs?raw";
import monacoSetupSource from "./monacoSetup.ts?raw";
import { CODE_EXTENSIONS, CODE_NAMES, PLAIN_TEXT, codeLanguageOf } from "./codeFiles";
import { kindOfFile } from "./openFiles";

/** The language registrations the installed Monaco has, by path: only their names are read, not loaded. */
const installed = Object.keys(import.meta.glob("../../../node_modules/monaco-editor/esm/vs/languages/definitions/*/register.js", { query: "?url" }));

/** The strings inside a Rust `const NAME: &[&str] = &[ ... ];`. */
function rustList(source: string, name: string): string[] {
  const match = new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\];`).exec(source);
  if (!match) throw new Error(`${name} not found in project_files.rs`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
}

describe("the source files the editor opens", () => {
  const server = projectFilesSource;

  it("are the same ones the server serves: a file listed on one side only would open to an error", () => {
    expect([...CODE_EXTENSIONS].sort()).toEqual(rustList(server, "CODE_EXTENSIONS").sort());
    expect([...CODE_NAMES].sort()).toEqual(rustList(server, "CODE_NAMES").sort());
  });

  it("never include what could hold a secret", () => {
    for (const name of ["env", "pem", "key", "pfx", "p12", "log", "sqlite", "db", "kdbx"]) {
      expect(CODE_EXTENSIONS).not.toContain(name);
    }
    for (const path of [".env", ".env.local", "id_rsa", "secrets.pem", "app.log"]) expect(codeLanguageOf(path)).toBeNull();
  });

  it("tell a file's language from its name, by extension or by its whole name", () => {
    expect(codeLanguageOf("src/Albi.Application/Services/PropuestaService.cs")).toBe("csharp");
    expect(codeLanguageOf("Components/DotacionPage.razor")).toBe("razor");
    expect(codeLanguageOf("Pages/Index.cshtml")).toBe("razor");
    expect(codeLanguageOf("src/App.TSX")).toBe("typescript");
    expect(codeLanguageOf("appsettings.json")).toBe("javascript");
    expect(codeLanguageOf("Dockerfile")).toBe("dockerfile");
    expect(codeLanguageOf("sub/dockerfile")).toBe("dockerfile");
    expect(codeLanguageOf(".gitignore")).toBe("ini");
    expect(codeLanguageOf("Albi.slnx")).toBe("xml");
    expect(codeLanguageOf("Albi.sln")).toBe(PLAIN_TEXT);
    expect(codeLanguageOf("README")).toBeNull();
    expect(codeLanguageOf("foto.png")).toBeNull();
  });

  it("make the viewer treat them as code, and keep Markdown, text, pictures and PDF as they were", () => {
    expect(kindOfFile("src/main.rs")).toBe("code");
    expect(kindOfFile("Dockerfile")).toBe("code");
    expect(kindOfFile("notas.md")).toBe("markdown");
    expect(kindOfFile("notas.txt")).toBe("text");
    expect(kindOfFile("foto.PNG")).toBe("image");
    expect(kindOfFile("guia.pdf")).toBe("pdf");
    expect(kindOfFile(".env")).toBeNull();
  });

  it("each have a loader in the editor's setup, and each loader points at a file the installed Monaco has", () => {
    const setup = monacoSetupSource;
    const loaders = new Map([...setup.matchAll(/^\s+(\w+): \(\) => import\("monaco-editor\/(languages\/definitions\/[\w-]+\/register\.js)"\)/gm)].map(m => [m[1], m[2]]));
    const languages = new Set([...CODE_EXTENSIONS, ...CODE_NAMES].map(n => codeLanguageOf(n.includes(".") || CODE_NAMES.includes(n) ? n : `x.${n}`)).filter((l): l is string => l !== null && l !== PLAIN_TEXT));
    for (const language of languages) expect(loaders.has(language), `no loader for ${language}`).toBe(true);
    for (const [language, path] of loaders) {
      expect(installed.some(found => found.endsWith(path)), `${language}: ${path}`).toBe(true);
    }
  });

  it("never takes a name of Object's own for a language", () => {
    for (const name of ["constructor", "toString", "x.valueOf", "__proto__", "a.hasOwnProperty"]) {
      expect(codeLanguageOf(name), name).toBeNull();
    }
  });
});
