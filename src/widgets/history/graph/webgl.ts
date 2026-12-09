// Whether this browser can draw WebGL. Kept apart from the scene so that asking does not load Three.js.

/** A context is made and thrown away; without the WebGL classes (tests, old engines) it is not even tried. */
export function webglAvailable(): boolean {
  if (typeof WebGL2RenderingContext === "undefined" && typeof WebGLRenderingContext === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}
