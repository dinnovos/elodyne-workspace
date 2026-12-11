// The pictures a message of the person names, shown under its text as thumbnails. A click opens one
// larger over the terminal (Esc, the close button or a click outside close it, and focus goes back to the
// thumbnail). The server finds each file in its own copy of the message; a picture that is gone, too big
// or not readable says so instead of leaving a hole.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImageOff, X } from "lucide-react";
import { HttpError } from "../../lib/api/client";
import { fetchMessageImage, type MessageImage } from "./transcriptApi";
import "./TerminalWidget.css";

type Loaded = { state: "loading" } | { state: "ready"; url: string } | { state: "failed"; reason: string };

/** What to tell the person when a picture cannot be shown. */
export function imageProblem(e: unknown): string {
  if (e instanceof HttpError && e.status === 413) return "La imagen pesa demasiado para mostrarla.";
  if (e instanceof HttpError && e.status === 404) return "La imagen ya no está.";
  return "No se pudo cargar la imagen.";
}

/** Reads one picture and gives back an address for it that is freed when the thumbnail goes. */
function useMessageImage(projectId: string, session: string, seq: number, n: number): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    setLoaded({ state: "loading" });
    fetchMessageImage(projectId, session, seq, n).then(
      blob => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setLoaded({ state: "ready", url });
      },
      (e: unknown) => { if (!cancelled) setLoaded({ state: "failed", reason: imageProblem(e) }); },
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, session, seq, n]);
  return loaded;
}

function Lightbox({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => before?.focus();
  }, []);
  return createPortal(
    <div className="mi-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        className="mi-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={name}
        onKeyDown={e => {
          if (e.key === "Escape") { e.stopPropagation(); onClose(); }
          // The close button is the only thing to reach: Tab stays on it.
          if (e.key === "Tab") { e.preventDefault(); closeRef.current?.focus(); }
        }}
      >
        <button ref={closeRef} type="button" className="mi-close" onClick={onClose} aria-label="Cerrar imagen" title="Cerrar (Esc)">
          <X size={16} aria-hidden="true" />
        </button>
        <img className="mi-large" src={url} alt={name} />
        <p className="mi-name">{name}</p>
      </div>
    </div>,
    document.body,
  );
}

function Thumb({ projectId, session, seq, image }: { projectId: string; session: string; seq: number; image: MessageImage }) {
  const loaded = useMessageImage(projectId, session, seq, image.n);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (loaded.state === "failed") {
    return <span className="mi-missing" role="img" aria-label={`${image.name}: ${loaded.reason}`}><ImageOff size={14} aria-hidden="true" /> {loaded.reason}</span>;
  }
  if (loaded.state === "loading") return <span className="mi-loading" aria-hidden="true" />;
  return (
    <>
      <button type="button" className="mi-thumb" onClick={() => setOpen(true)} aria-label={`Ver ${image.name} más grande`} title={image.name}>
        <img src={loaded.url} alt={image.name} />
      </button>
      {open && <Lightbox url={loaded.url} name={image.name} onClose={close} />}
    </>
  );
}

export function MessageImages({ projectId, session, seq, images }: {
  projectId: string; session: string; seq: number; images: MessageImage[];
}) {
  return (
    <div className="mi-row">
      {images.map(image => <Thumb key={image.n} projectId={projectId} session={session} seq={seq} image={image} />)}
    </div>
  );
}

/** The message's text without the places it named its pictures: the pictures are shown instead. */
export function textWithoutImages(text: string, images: MessageImage[] | undefined): string {
  if (!images?.length) return text;
  let rest = text;
  for (const { matched } of images) rest = rest.split(matched).join(" ");
  return rest.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
