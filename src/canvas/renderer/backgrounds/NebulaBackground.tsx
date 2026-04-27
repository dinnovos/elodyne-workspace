import { useEffect, useRef } from "react";

interface Node {
  x: number; y: number;
  vx: number; vy: number;
  r: number;
  alpha: number;
  pulse: number;
  pulseSpeed: number;
}

interface Signal {
  fromIdx: number; toIdx: number;
  progress: number;
  speed: number;
  alpha: number;
}

const COUNT        = 140;
const CONNECT_DIST = 130;
const MAX_SIGNALS  = 55;

export function NebulaBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId = 0;
    let nodes:   Node[]   = [];
    let signals: Signal[] = [];

    const rnd = (a: number, b: number) => a + Math.random() * (b - a);

    const init = () => {
      const W = canvas.width, H = canvas.height;
      nodes = Array.from({ length: COUNT }, () => ({
        x: rnd(0, W), y: rnd(0, H),
        vx: rnd(-0.28, 0.28),
        vy: rnd(-0.28, 0.28),
        r: rnd(1.2, 3.2),
        alpha: rnd(0.3, 0.9),
        pulse: rnd(0, Math.PI * 2),
        pulseSpeed: rnd(0.012, 0.035),
      }));
      signals = [];
    };

    // Find all pairs within connect distance
    const getEdge = (i: number, j: number) => {
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      return Math.sqrt(dx * dx + dy * dy);
    };

    const spawnSignal = () => {
      // pick a random node that has at least one neighbor
      const i = Math.floor(Math.random() * nodes.length);
      const neighbors: number[] = [];
      for (let j = 0; j < nodes.length; j++) {
        if (j !== i && getEdge(i, j) < CONNECT_DIST) neighbors.push(j);
      }
      if (neighbors.length === 0) return;
      const j = neighbors[Math.floor(Math.random() * neighbors.length)];
      signals.push({ fromIdx: i, toIdx: j, progress: 0, speed: rnd(0.006, 0.018), alpha: rnd(0.5, 1.0) });
    };

    const draw = () => {
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);

      // ── Update nodes ──────────────────────────────────────────────────────────
      nodes.forEach(n => {
        n.x += n.vx; n.y += n.vy;
        n.pulse += n.pulseSpeed;
        if (n.x < 0) { n.x = 0; n.vx *= -1; }
        if (n.x > W) { n.x = W; n.vx *= -1; }
        if (n.y < 0) { n.y = 0; n.vy *= -1; }
        if (n.y > H) { n.y = H; n.vy *= -1; }
      });

      // ── Spawn signals ─────────────────────────────────────────────────────────
      if (signals.length < MAX_SIGNALS && Math.random() < 0.12) spawnSignal();

      // ── Draw edges ────────────────────────────────────────────────────────────
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const dist = getEdge(i, j);
          if (dist >= CONNECT_DIST) continue;
          const fade = 1 - dist / CONNECT_DIST;
          const a = nodes[i], b = nodes[j];
          const alpha = fade * 0.55 * Math.min(a.alpha, b.alpha);
          ctx.strokeStyle = `rgba(190,190,195,${alpha})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }

      // ── Draw signals (pulses traveling along edges) ───────────────────────────
      signals = signals.filter(s => {
        s.progress += s.speed;
        if (s.progress >= 1) return false;
        if (s.fromIdx >= nodes.length || s.toIdx >= nodes.length) return false;
        const a = nodes[s.fromIdx], b = nodes[s.toIdx];
        if (getEdge(s.fromIdx, s.toIdx) >= CONNECT_DIST) return false;
        const px = a.x + (b.x - a.x) * s.progress;
        const py = a.y + (b.y - a.y) * s.progress;
        // trail
        const g = ctx.createRadialGradient(px, py, 0, px, py, 8);
        g.addColorStop(0, `rgba(210,210,215,${s.alpha * 0.55})`);
        g.addColorStop(1, "rgba(190,190,195,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
        // bright core
        ctx.fillStyle = `rgba(230,230,232,${s.alpha * 0.90})`;
        ctx.beginPath(); ctx.arc(px, py, 1.8, 0, Math.PI * 2); ctx.fill();
        return true;
      });

      // ── Draw nodes ────────────────────────────────────────────────────────────
      nodes.forEach(n => {
        const tw = 0.65 + 0.35 * Math.sin(n.pulse);
        const a  = n.alpha * tw;
        // glow
        const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r * 4);
        g.addColorStop(0, `rgba(190,190,195,${a * 0.28})`);
        g.addColorStop(1, "rgba(170,170,175,0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 4, 0, Math.PI * 2); ctx.fill();
        // core dot
        ctx.fillStyle = `rgba(205,205,210,${a})`;
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill();
      });

      animId = requestAnimationFrame(draw);
    };

    const resize = () => {
      canvas.width  = canvas.offsetWidth;
      canvas.height = canvas.offsetHeight;
      init();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    draw();

    return () => { cancelAnimationFrame(animId); ro.disconnect(); };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 0 }}
    />
  );
}
