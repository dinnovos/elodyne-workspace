// The code editor, in the smallest form that reads a file: Monaco's core, only the features reading needs (cursor
// keys, find, folding, brackets, clipboard, go to line), the editor's own worker, and each language loaded when a file
// of it is opened. No language service: no TypeScript, JSON, CSS or HTML worker is ever started. Imported only by
// `CodeViewer`, which is loaded on demand, so none of this weighs on the app until a source file is opened.

import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
// Monaco's package map only exposes `.js` files, so its icon font styles are reached by path.
import "../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon-modifiers.css";
import "monaco-editor/editor/common/standaloneStrings.js";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/readOnlyMessage/browser/contribution.js";
import "monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js";

(self as { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** Each language registers itself when asked for; its tokenizer is a further chunk, read when a model of it is made. */
const LANGUAGES: Readonly<Record<string, () => Promise<unknown>>> = {
  bat: () => import("monaco-editor/languages/definitions/bat/register.js"),
  cpp: () => import("monaco-editor/languages/definitions/cpp/register.js"),
  csharp: () => import("monaco-editor/languages/definitions/csharp/register.js"),
  css: () => import("monaco-editor/languages/definitions/css/register.js"),
  dockerfile: () => import("monaco-editor/languages/definitions/dockerfile/register.js"),
  go: () => import("monaco-editor/languages/definitions/go/register.js"),
  graphql: () => import("monaco-editor/languages/definitions/graphql/register.js"),
  hcl: () => import("monaco-editor/languages/definitions/hcl/register.js"),
  html: () => import("monaco-editor/languages/definitions/html/register.js"),
  ini: () => import("monaco-editor/languages/definitions/ini/register.js"),
  java: () => import("monaco-editor/languages/definitions/java/register.js"),
  javascript: () => import("monaco-editor/languages/definitions/javascript/register.js"),
  kotlin: () => import("monaco-editor/languages/definitions/kotlin/register.js"),
  less: () => import("monaco-editor/languages/definitions/less/register.js"),
  lua: () => import("monaco-editor/languages/definitions/lua/register.js"),
  php: () => import("monaco-editor/languages/definitions/php/register.js"),
  powershell: () => import("monaco-editor/languages/definitions/powershell/register.js"),
  protobuf: () => import("monaco-editor/languages/definitions/protobuf/register.js"),
  python: () => import("monaco-editor/languages/definitions/python/register.js"),
  razor: () => import("monaco-editor/languages/definitions/razor/register.js"),
  ruby: () => import("monaco-editor/languages/definitions/ruby/register.js"),
  rust: () => import("monaco-editor/languages/definitions/rust/register.js"),
  scss: () => import("monaco-editor/languages/definitions/scss/register.js"),
  shell: () => import("monaco-editor/languages/definitions/shell/register.js"),
  sql: () => import("monaco-editor/languages/definitions/sql/register.js"),
  swift: () => import("monaco-editor/languages/definitions/swift/register.js"),
  typescript: () => import("monaco-editor/languages/definitions/typescript/register.js"),
  xml: () => import("monaco-editor/languages/definitions/xml/register.js"),
  yaml: () => import("monaco-editor/languages/definitions/yaml/register.js"),
};

/** Monaco, ready to show a file of `language`. */
export async function loadMonaco(language: string): Promise<typeof monaco> {
  await LANGUAGES[language]?.();
  return monaco;
}
