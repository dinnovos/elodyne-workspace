// A source file in the code editor, read only (the manual save of source files is a separate decision).
// Loaded on demand by `FileViewer`: Monaco is the heaviest part of the app and most files never need it.

import { useEffect, useRef, useState } from "react";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { useTheme } from "../../hooks/useTheme";
import { editorThemeOf } from "./codeTheme";
import { loadMonaco } from "./monacoSetup";

const THEME_NAME = "elodyne";
const FONT_SIZE_PX = 12.5;
const FALLBACK_FONT = "monospace";
const EDITOR_PADDING_PX = 8;

function applyTheme(monaco: typeof Monaco, host: HTMLElement): void {
  const style = getComputedStyle(host);
  const theme = editorThemeOf(name => style.getPropertyValue(name));
  monaco.editor.defineTheme(THEME_NAME, { base: theme.base, inherit: true, rules: [], colors: theme.colors });
  monaco.editor.setTheme(THEME_NAME);
}

export default function CodeViewer({ text, language, label }: { text: string; language: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<typeof Monaco | null>(null);
  const { theme } = useTheme();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
    let model: Monaco.editor.ITextModel | null = null;
    setFailed(false);
    loadMonaco(language).then(
      monaco => {
        const element = host.current;
        if (!alive || !element) return;
        try {
          api.current = monaco;
          applyTheme(monaco, element);
          model = monaco.editor.createModel(text, language);
          editor = monaco.editor.create(element, {
            model,
            readOnly: true,
            ariaLabel: label,
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontFamily: getComputedStyle(element).getPropertyValue("--font-data").trim() || FALLBACK_FONT,
            fontSize: FONT_SIZE_PX,
            padding: { top: EDITOR_PADDING_PX, bottom: EDITOR_PADDING_PX },
            fixedOverflowWidgets: true,
            renderWhitespace: "none",
            wordWrap: "off",
          });
        } catch (e) {
          console.error("could not create the code editor", e);
          editor?.dispose();
          model?.dispose();
          editor = null;
          model = null;
          setFailed(true);
        }
      },
      () => { if (alive) setFailed(true); },
    );
    return () => {
      alive = false;
      editor?.dispose();
      model?.dispose();
    };
  }, [text, language, label]);

  // Changing the theme with the file open repaints it at once.
  useEffect(() => {
    if (api.current && host.current) applyTheme(api.current, host.current);
  }, [theme]);

  if (failed) return <p className="fv-note fv-note--problem" role="alert">No pude cargar el editor de código.</p>;
  return <div className="fv-code" ref={host} />;
}
