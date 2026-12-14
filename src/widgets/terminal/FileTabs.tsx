// The strip over the centre when a file is open: "Terminal" first (its shell keeps running behind it),
// then each open file with its name, the one on screen raised.

import { FileText, Image, SquareTerminal, X } from "lucide-react";
import { fileKey, fileName, kindOfFile, TERMINAL_TAB, type FileRef } from "./openFiles";

export function FileTabs({ files, active, onSelect, onClose }: {
  files: readonly FileRef[]; active: string; onSelect: (key: string) => void; onClose: (key: string) => void;
}) {
  return (
    <div className="ftabs" role="tablist" aria-label="Terminal y archivos abiertos">
      <button type="button" role="tab" className="ftab" aria-selected={active === TERMINAL_TAB} onClick={() => onSelect(TERMINAL_TAB)}>
        <SquareTerminal size={13} aria-hidden="true" /> Terminal
      </button>
      {files.map(file => {
        const key = fileKey(file);
        const Icon = kindOfFile(file.path) === "image" ? Image : FileText;
        return (
          <span key={key} className="ftab-wrap">
            <button type="button" role="tab" className="ftab" aria-selected={active === key} title={file.path} onClick={() => onSelect(key)}>
              <Icon size={13} aria-hidden="true" /> <span className="ftab-name">{fileName(file.path)}</span>
            </button>
            <button type="button" className="ftab-close" aria-label={`Cerrar ${fileName(file.path)}`} onClick={() => onClose(key)}>
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        );
      })}
    </div>
  );
}
