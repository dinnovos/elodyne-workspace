import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { WidgetProps } from "../../canvas/registry/types";
import "./DynamicWidget.css";

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

function MarkdownRenderer({ content }: { content: string }) {
  return (
    <div className="dyn-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}

interface GalleryItem {
  src: string;
  caption?: string;
}

function GalleryRenderer({ items }: { items: GalleryItem[] }) {
  return (
    <div className="dyn-gallery">
      {items.map((item, i) => (
        <figure key={i} className="dyn-gallery-item">
          <img src={item.src} alt={item.caption ?? `imagen ${i + 1}`} className="dyn-gallery-img" />
          {item.caption && <figcaption className="dyn-gallery-caption">{item.caption}</figcaption>}
        </figure>
      ))}
    </div>
  );
}

function TableRenderer({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  return (
    <div className="dyn-table-wrap">
      <table className="dyn-table">
        <thead>
          <tr>{columns.map((col, i) => <th key={i}>{col}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => <td key={j}>{String(cell ?? "")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// DynamicWidget
// ---------------------------------------------------------------------------

export function DynamicWidget({ config }: WidgetProps) {
  const contentType = config.content_type as string | undefined;
  const content     = config.content     as string | undefined;
  const items       = config.items       as GalleryItem[] | undefined;
  const columns     = config.columns     as string[] | undefined;
  const rows        = config.rows        as unknown[][] | undefined;

  return (
    <div className="dyn-root">
      {contentType === "markdown" && content != null && (
        <MarkdownRenderer content={content} />
      )}
      {contentType === "gallery" && items != null && (
        <GalleryRenderer items={items} />
      )}
      {contentType === "table" && columns != null && rows != null && (
        <TableRenderer columns={columns} rows={rows} />
      )}
      {!contentType && (
        <div className="dyn-empty">Sin contenido</div>
      )}
    </div>
  );
}
