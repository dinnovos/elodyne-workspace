import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../lib/api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/client")>()),
  apiPostBinary: vi.fn(),
}));

import { apiPostBinary } from "../../lib/api/client";
import { HttpError } from "../../lib/api/client";
import { attachmentLine, fileName, MAX_ATTACHMENTS_AT_ONCE, MAX_PATH_CHARS, uploadAttachment } from "./attachments";

describe("attachmentLine", () => {
  it("quotes each path and leaves a space after, so the person can keep typing", () => {
    const line = attachmentLine(["C:\\Users\\me\\Screenshot (1).png", "D:\\docs\\a b.pdf"]);
    expect(line.text).toBe('"C:\\Users\\me\\Screenshot (1).png" "D:\\docs\\a b.pdf" ');
    expect(line.typed).toBe(2);
    expect(line.refused).toEqual([]);
  });

  it.each(["$(calc)", "a`b", 'a"b', "%USERPROFILE%", "a!b", "a\nb", "a\u202eb", "a\u200bb", "a\u201dscalc\u201cb"])(
    "refuses %j, which a shell or the terminal could act on",
    bad => {
      const line = attachmentLine([`C:\\x\\${bad}.png`]);
      expect(line.text).toBe("");
      expect(line.refused).toHaveLength(1);
    },
  );

  it("types the safe ones and reports the others", () => {
    const line = attachmentLine(["C:\\ok.png", "C:\\$bad.png"]);
    expect(line.text).toBe('"C:\\ok.png" ');
    expect(line.refused).toEqual(["C:\\$bad.png"]);
  });

  it("refuses a path ending in a backslash, which would escape the closing quote", () => {
    expect(attachmentLine(["C:\\folder\\"]).typed).toBe(0);
  });

  it("refuses empty and too long paths", () => {
    expect(attachmentLine([""]).typed).toBe(0);
    expect(attachmentLine(["C:\\" + "a".repeat(MAX_PATH_CHARS)]).typed).toBe(0);
  });

  it("types at most the cap and says there were more", () => {
    const many = Array.from({ length: MAX_ATTACHMENTS_AT_ONCE + 3 }, (_, i) => `C:\\f${i}.png`);
    const line = attachmentLine(many);
    expect(line.typed).toBe(MAX_ATTACHMENTS_AT_ONCE);
    expect(line.tooMany).toBe(true);
  });
});

describe("fileName", () => {
  it("takes the last part of either kind of path", () => {
    expect(fileName("C:\\a\\b.png")).toBe("b.png");
    expect(fileName("/a/b.png")).toBe("b.png");
  });
});

describe("uploadAttachment", () => {
  beforeEach(() => { vi.mocked(apiPostBinary).mockReset(); });

  it("sends the image to the terminal's attachments and gives back the path", async () => {
    vi.mocked(apiPostBinary).mockResolvedValue({ path: "C:\\x\\pasted-1.png" });
    const image = new Blob(["x"], { type: "image/png" });
    await expect(uploadAttachment("term 1", image)).resolves.toBe("C:\\x\\pasted-1.png");
    expect(apiPostBinary).toHaveBeenCalledWith("/api/v1/terminal/sessions/term%201/attachments", image, "image/png");
  });

  it.each([
    [404, "ya no existe"],
    [413, "demasiado grande"],
    [415, "PNG, JPEG, GIF o WebP"],
    [429, "demasiados adjuntos"],
  ])("words a %i answer in Spanish, not with the server's text", async (status, words) => {
    vi.mocked(apiPostBinary).mockRejectedValue(new HttpError("only PNG images are accepted", status));
    await expect(uploadAttachment("t", new Blob(["x"]))).rejects.toThrow(words);
  });

  it("says Elodyne does not answer when the request itself fails", async () => {
    vi.mocked(apiPostBinary).mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(uploadAttachment("t", new Blob(["x"]))).rejects.toThrow("no responde");
  });
});
