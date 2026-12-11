// Where files are dropped or picked to become sources. In a browser the page takes the drop; in the
// desktop app Tauri tells the window, not the page, and hands over only paths, so the zone also asks
// (by `dropKey`) to be the one under the pointer. Shared by the Sources widget and the documents tab.

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { registerDropTarget } from "../terminal/dropTarget";
import { ACCEPT_ATTRIBUTE } from "./files";
import "./SourcesWidget.css";

const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

export function SourceDropZone({ dropKey, busy, onFiles, onPaths }: {
  /** Unique among the zones on screen; also the zone's `data-drop-key`. */
  dropKey: string;
  busy: boolean;
  onFiles: (files: File[]) => void;
  onPaths: (paths: string[]) => void;
}) {
  const [over, setOver] = useState(false);
  const zoneRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pathsRef = useRef(onPaths);
  pathsRef.current = onPaths;

  useEffect(() => {
    const zone = zoneRef.current;
    if (!zone) return;
    return registerDropTarget(dropKey, zone, paths => pathsRef.current(paths));
  }, [dropKey]);

  const onDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setOver(false);
    onFiles(Array.from(event.dataTransfer.files));
  };
  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    onFiles(picked);
  };

  return (
    <>
      <button
        type="button"
        className={`sw-drop${over ? " sw-drop--over" : ""}`}
        ref={zoneRef}
        data-drop-key={dropKey}
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {busy ? "Guardando…" : "Suelta aquí archivos .md o .txt, o haz clic para elegirlos"}
      </button>
      <input ref={inputRef} type="file" hidden multiple accept={ACCEPT_ATTRIBUTE} onChange={onPick} />
    </>
  );
}
