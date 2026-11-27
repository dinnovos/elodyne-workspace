// Test setup: what the app's webview has and jsdom does not.

import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => cleanup());

if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => {};
}
if (typeof Element.prototype.scrollTo !== "function") {
  Element.prototype.scrollTo = () => {};
}
if (typeof globalThis.CSS?.escape !== "function") {
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    writable: true,
    value: { ...(globalThis.CSS ?? {}), escape: (s: string) => s.replace(/["\\]/g, "\\$&") },
  });
}
if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  });
}
