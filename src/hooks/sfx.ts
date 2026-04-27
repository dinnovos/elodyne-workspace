let _ctx: AudioContext | null = null;
let _enabled = localStorage.getItem("elodyne:sfx") !== "false";

function getCtx(): AudioContext | null {
  if (!_enabled) return null;
  try {
    if (!_ctx) _ctx = new AudioContext();
    if (_ctx.state === "suspended") void _ctx.resume();
    return _ctx;
  } catch {
    return null;
  }
}

function tone(
  freq: number,
  dur: number,
  type: OscillatorType = "sine",
  vol = 0.06,
  delay = 0,
): void {
  const c = getCtx();
  if (!c) return;
  const osc  = c.createOscillator();
  const gain = c.createGain();
  osc.connect(gain);
  gain.connect(c.destination);
  osc.type = type;
  osc.frequency.setValueAtTime(freq, c.currentTime + delay);
  gain.gain.setValueAtTime(0, c.currentTime + delay);
  gain.gain.linearRampToValueAtTime(vol, c.currentTime + delay + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + delay + dur);
  osc.start(c.currentTime + delay);
  osc.stop(c.currentTime + delay + dur + 0.015);
}

export function setSfxEnabled(value: boolean): void {
  _enabled = value;
  localStorage.setItem("elodyne:sfx", String(value));
}

export function isSfxEnabled(): boolean {
  return _enabled;
}

export const sfx = {
  // Widget abre — acorde ascendente Do → Sol
  open: () => {
    tone(523, 0.09, "sine", 0.055);
    tone(784, 0.14, "sine", 0.035, 0.05);
  },

  // Widget cierra — descenso Sol → Do
  close: () => {
    tone(392, 0.08, "sine", 0.050);
    tone(262, 0.13, "sine", 0.035, 0.07);
  },

  // Inicio de drag — clic suave percusivo
  grab: () => tone(200, 0.04, "triangle", 0.045),

  // Fin de drag / aterrizaje — doble impacto
  snap: () => {
    tone(440, 0.04, "triangle", 0.055);
    tone(554, 0.10, "sine",     0.028, 0.04);
  },

  // Mensaje recibido — campana alta
  message: () => tone(987, 0.14, "sine", 0.038),

  // Voz ON — arpeggio ascendente Do Mi Sol
  voiceOn: () => {
    tone(523, 0.09, "sine", 0.048);
    tone(659, 0.09, "sine", 0.038, 0.10);
    tone(784, 0.14, "sine", 0.038, 0.20);
  },

  // Voz OFF — arpeggio descendente Sol Mi Do
  voiceOff: () => {
    tone(784, 0.09, "sine", 0.038);
    tone(659, 0.09, "sine", 0.038, 0.10);
    tone(523, 0.14, "sine", 0.038, 0.20);
  },

  // Error — buzz breve disonante
  error: () => {
    tone(160, 0.12, "square", 0.038);
    tone(130, 0.18, "square", 0.028, 0.11);
  },
};
