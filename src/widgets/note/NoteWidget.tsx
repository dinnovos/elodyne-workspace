import { useState, useCallback, useRef } from "react";
import type { WidgetProps } from "../../canvas/registry/types";
import { useDesktopStore } from "../../canvas/layout/store";
import "./NoteWidget.css";

function inferTitle(content: string): string {
  const line = content.split("\n").find(l => l.trim());
  if (!line) return "Nota";
  const words = line.trim().split(/\s+/).slice(0, 6).join(" ");
  return words.length > 40 ? words.slice(0, 40) + "…" : words;
}

export function NoteWidget({ id, config }: WidgetProps) {
  const initialContent        = (config.content as string | undefined) ?? "";
  const [content, setContent] = useState(initialContent);
  const [saved, setSaved]     = useState(false);
  const saveTimer             = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updateConfig          = useDesktopStore(s => s.updateConfig);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const value = e.target.value;
      setContent(value);
      updateConfig(id, { content: value });
      setSaved(false);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => setSaved(true), 800);
    },
    [id, updateConfig],
  );

  return (
    <div className="note-root">
      <div className="note-header">
        <span className="note-title">{inferTitle(content)}</span>
        {saved && <span className="note-saved">Guardado</span>}
      </div>
      <textarea
        className="note-textarea"
        value={content}
        onChange={handleChange}
        placeholder="Escribe aquí tu nota…"
        spellCheck={false}
      />
    </div>
  );
}
