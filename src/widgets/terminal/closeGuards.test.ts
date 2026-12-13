import { describe, expect, it } from "vitest";
import { vi } from "vitest";
import { closeNote, registerCloseGuard, requestClose } from "./closeGuards";

describe("close guards", () => {
  it("speaks for the widget while it is registered, and not after", () => {
    const off = registerCloseGuard("w1", () => "Queda una tarea");
    expect(closeNote("w1")).toBe("Queda una tarea");
    expect(closeNote("other")).toBeNull();
    off();
    expect(closeNote("w1")).toBeNull();
  });

  it("is not removed by the cleanup of an older registration of the same widget", () => {
    const first = registerCloseGuard("w2", () => "uno");
    registerCloseGuard("w2", () => "dos");
    first();
    expect(closeNote("w2")).toBe("dos");
  });
});

describe("closing a widget", () => {
  it("closes at once when the widget has nothing to say", () => {
    const close = vi.fn();
    const ask = vi.fn();
    requestClose("nobody", close, ask);
    expect(close).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks first when it has, and closes only when the person confirms", () => {
    const off = registerCloseGuard("w3", () => "Queda una tarea");
    const close = vi.fn();
    const ask = vi.fn();
    requestClose("w3", close, ask);
    expect(close).not.toHaveBeenCalled();
    expect(ask.mock.calls[0][0]).toMatchObject({ message: "Queda una tarea", danger: true });
    ask.mock.calls[0][0].onConfirm();
    expect(close).toHaveBeenCalledTimes(1);
    off();
  });
});
