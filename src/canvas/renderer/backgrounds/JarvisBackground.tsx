import { useEffect, useRef } from "react";

const TAU = Math.PI * 2;
const C1  = (a: number) => `rgba(0,212,245,${a})`;
const C2  = (a: number) => `rgba(0,175,215,${a})`;
const C3  = (a: number) => `rgba(0,130,175,${a})`;
const HL  = (a: number) => `rgba(160,245,255,${a})`;
const WH  = (a: number) => `rgba(220,250,255,${a})`;
const ri  = (a: number, b: number) => Math.floor(a + Math.random() * (b - a));
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

interface PanelData {
  tl: { arcs: number[]; targets: number[] };
  tr: { value: number; target: number };
  bl: { bars: number[]; targets: number[] };
  br: { value: number; target: number };
}

interface LogLine { text: string; indent: number }

const LOG_TEMPLATES: LogLine[] = [
  { text: "SYS READY : NOMINAL",  indent: 0 },
  { text: "SECTOR #%N : ONLINE",  indent: 0 },
  { text: "  PWR    : %V MW",     indent: 1 },
  { text: "  SYNC   : %P%",       indent: 1 },
  { text: "FIREWALL 0x%H OK",     indent: 0 },
  { text: "NEURAL SYNC DONE",     indent: 0 },
  { text: "  LATENCY: %Lms",      indent: 1 },
  { text: "VEC SEARCH 1536D",     indent: 0 },
  { text: "AGENT #%N EXEC",       indent: 0 },
  { text: "  STATUS : OK",        indent: 1 },
  { text: "MEM 0x%H ALLOC",       indent: 0 },
  { text: "SCAN 2.4GHz...",       indent: 0 },
  { text: "  DELTA  : +%P%",      indent: 1 },
  { text: "CORE TEMP: %V°C",      indent: 0 },
  { text: "ROUTING VIA 0x%H",     indent: 0 },
  { text: "  RELAY  : UP",        indent: 1 },
  { text: "INGEST BATCH OK",      indent: 0 },
  { text: "PROC LOAD: %P%",       indent: 0 },
  { text: "SECTOR #%N : IDLE",    indent: 0 },
  { text: "  QUEUE  : %N TASKS",  indent: 1 },
  { text: "EMBED DIM: 1536",      indent: 0 },
  { text: "GRAPH UPD: +%N NODES", indent: 0 },
  { text: "  LINKS  : %N NEW",    indent: 1 },
  { text: "CONFLICT SCAN OK",     indent: 0 },
];

function fillTemplate(tpl: LogLine): LogLine {
  const text = tpl.text
    .replace("%N", String(ri(10, 99)))
    .replace("%V", rnd(20, 99).toFixed(1))
    .replace("%P", rnd(60, 99).toFixed(1))
    .replace("%H", Math.floor(Math.random() * 0xFFFF).toString(16).toUpperCase().padStart(4, "0"))
    .replace("%L", String(ri(4, 28)));
  return { text, indent: tpl.indent };
}

export function JarvisBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId = 0, t = 0, scanY = 0, refreshTimer = 0;
    let W = 0, H = 0, R = 0, cx = 0, cy = 0;

    // ── Corner panel data ──────────────────────────────────────────────────────
    const data: PanelData = {
      tl: { arcs: [0.72, 0.48, 0.85, 0.31], targets: [0.72, 0.48, 0.85, 0.31] },
      tr: { value: 0.65, target: 0.65 },
      bl: { bars: [0.55, 0.82, 0.38, 0.67, 0.44], targets: [0.55, 0.82, 0.38, 0.67, 0.44] },
      br: { value: 55, target: 55 },
    };

    // ── Side panel state ───────────────────────────────────────────────────────
    const logLines: LogLine[] = [];
    let logTimer = 0;
    // Pre-seed with a few lines so panel isn't empty on first render
    for (let i = 0; i < 6; i++) logLines.push(fillTemplate(LOG_TEMPLATES[i % LOG_TEMPLATES.length]));

    const refreshData = () => {
      data.tl.targets = data.tl.arcs.map(() => rnd(0.15, 0.95));
      data.tr.target  = rnd(0.20, 0.95);
      data.bl.targets = data.bl.bars.map(() => rnd(0.10, 0.95));
      data.br.target  = ri(20, 90);
    };

    // ── Corner bracket frame ───────────────────────────────────────────────────
    const brackets = (x: number, y: number, w: number, h: number, a = 0.55) => {
      const S = 12;
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = C1(a);
      ([[x,y,1,1],[x+w,y,-1,1],[x,y+h,1,-1],[x+w,y+h,-1,-1]] as const).forEach(([bx,by,dx,dy]) => {
        ctx.beginPath(); ctx.moveTo(bx+dx*S,by); ctx.lineTo(bx,by); ctx.lineTo(bx,by+dy*S); ctx.stroke();
      });
      ctx.strokeStyle = C3(0.18); ctx.lineWidth = 0.5;
      ctx.strokeRect(x, y, w, h);
    };

    // ── Hex background grid ────────────────────────────────────────────────────
    const drawHexGrid = () => {
      const hr = 22, hh = hr * Math.sqrt(3) / 2;
      ctx.lineWidth = 0.45;
      for (let row = -2; row < H / (hh * 2) + 3; row++) {
        for (let col = -2; col < W / (hr * 1.5) + 3; col++) {
          const hx = col * hr * 1.5;
          const hy = row * hh * 2 + (col % 2 ? hh : 0);
          ctx.strokeStyle = C3(0.045);
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = (Math.PI / 3) * i;
            i === 0
              ? ctx.moveTo(hx + hr * Math.cos(a), hy + hr * Math.sin(a))
              : ctx.lineTo(hx + hr * Math.cos(a), hy + hr * Math.sin(a));
          }
          ctx.closePath(); ctx.stroke();
        }
      }
    };

    // ── Very faint outer decoration rings ─────────────────────────────────────
    const drawOuterDecor = () => {
      [1.62, 1.45, 1.26, 1.08].forEach((f, i) => {
        ctx.strokeStyle = C3(0.03 + i * 0.015);
        ctx.lineWidth = 0.5;
        ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, TAU); ctx.stroke();
      });
    };

    // ── Main HUD ring with tick marks and bright arc ───────────────────────────
    const drawMainRing = () => {
      const ro = R, ri2 = R * 0.90;

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.10);
      for (let i = 0; i < 240; i++) {
        const a   = (TAU / 240) * i;
        const big = i % 12 === 0, med = i % 4 === 0;
        const len = big ? 14 : med ? 8 : 3.5;
        const al  = big ? 0.65 : med ? 0.35 : 0.16;
        ctx.strokeStyle = C1(al); ctx.lineWidth = big ? 1.3 : 0.7;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * ro,       Math.sin(a) * ro);
        ctx.lineTo(Math.cos(a) * (ro+len), Math.sin(a) * (ro+len));
        ctx.stroke();
      }
      ctx.restore();

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-t * 0.06);
      ctx.strokeStyle = C2(0.28); ctx.lineWidth = 0.9;
      ctx.setLineDash([8, 10]);
      ctx.beginPath(); ctx.arc(0, 0, ro * 1.055, 0, TAU); ctx.stroke();
      ctx.setLineDash([]); ctx.restore();

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-t * 0.16);
      for (let i = 0; i < 96; i++) {
        const a   = (TAU / 96) * i;
        const big = i % 8 === 0;
        ctx.strokeStyle = C2(big ? 0.50 : 0.18); ctx.lineWidth = big ? 1.1 : 0.65;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * ri2,       Math.sin(a) * ri2);
        ctx.lineTo(Math.cos(a) * (ri2 - (big ? 10 : 4)), Math.sin(a) * (ri2 - (big ? 10 : 4)));
        ctx.stroke();
      }
      ctx.restore();

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.22);
      ctx.strokeStyle = C1(0.09); ctx.lineWidth = ro - ri2;
      ctx.setLineDash([18, 10]);
      ctx.beginPath(); ctx.arc(0, 0, (ro + ri2) / 2, 0, TAU); ctx.stroke();
      ctx.setLineDash([]); ctx.restore();

      const progress = 0.52 + 0.34 * Math.abs(Math.sin(t * 0.38));
      const aStart   = -Math.PI / 2 + t * 0.22;
      const aEnd     = aStart + TAU * progress;

      ctx.shadowBlur = 22; ctx.shadowColor = C1(0.8);
      ctx.strokeStyle = C1(0.55); ctx.lineWidth = 7;
      ctx.beginPath(); ctx.arc(cx, cy, ro, aStart, aEnd); ctx.stroke();

      ctx.shadowBlur = 12; ctx.shadowColor = C1(0.9);
      ctx.strokeStyle = C1(0.82); ctx.lineWidth = 3.5;
      ctx.beginPath(); ctx.arc(cx, cy, ro, aStart, aEnd); ctx.stroke();

      ctx.shadowBlur = 6; ctx.shadowColor = HL(1.0);
      ctx.strokeStyle = HL(0.95); ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(cx, cy, ro, aStart, aEnd); ctx.stroke();
      ctx.shadowBlur = 0;

      for (let i = 0; i < 6; i++) {
        const a = (TAU / 6) * i + t * 0.15;
        ctx.shadowBlur = 10; ctx.shadowColor = C1(0.9);
        ctx.strokeStyle = C1(0.80); ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(cx, cy, ro * 1.015, a - 0.12, a + 0.12); ctx.stroke();
        ctx.shadowBlur = 0;
      }
    };

    // ── Radar sweep ────────────────────────────────────────────────────────────
    const drawRadar = () => {
      const rR = R * 0.84, sweepA = t * 0.85, trailLen = Math.PI * 0.55;

      ctx.save(); ctx.translate(cx, cy);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rR);
      grad.addColorStop(0, C1(0.08));
      grad.addColorStop(0.7, C1(0.04));
      grad.addColorStop(1, C1(0.00));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, rR, sweepA - trailLen, sweepA);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.strokeStyle = C2(0.22); ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.arc(cx, cy, rR, 0, TAU); ctx.stroke();

      ctx.shadowBlur = 12; ctx.shadowColor = C1(0.85);
      ctx.strokeStyle = C1(0.70); ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(sweepA) * rR, cy + Math.sin(sweepA) * rR);
      ctx.stroke();
      ctx.shadowBlur = 0;

      for (let i = 0; i < 5; i++) {
        const ba = (TAU / 5) * i + 0.4;
        const br2 = rR * (0.3 + 0.6 * ((i * 0.618) % 1));
        const bx = cx + Math.cos(ba) * br2, by = cy + Math.sin(ba) * br2;
        const age = ((sweepA - ba) % TAU + TAU) % TAU;
        const fade = Math.max(0, 1 - age / (Math.PI * 0.8));
        if (fade > 0.05) {
          ctx.shadowBlur = 8; ctx.shadowColor = C1(fade);
          ctx.fillStyle = C1(fade * 0.9);
          ctx.beginPath(); ctx.arc(bx, by, 3, 0, TAU); ctx.fill();
          ctx.shadowBlur = 0;
        }
      }
    };

    // ── Inner concentric rings ─────────────────────────────────────────────────
    const drawInnerRings = () => {
      const rA = R * 0.72;
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-t * 0.18);
      ctx.strokeStyle = C2(0.28); ctx.lineWidth = 0.9;
      ctx.setLineDash([12, 7]);
      ctx.beginPath(); ctx.arc(0, 0, rA, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      [0, Math.PI/2, Math.PI, Math.PI*1.5].forEach(a => {
        ctx.shadowBlur = 10; ctx.shadowColor = C1(0.85);
        ctx.strokeStyle = C1(0.80); ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(0, 0, rA, a - 0.22, a + 0.22); ctx.stroke();
        ctx.shadowBlur = 0;
      });
      ctx.restore();

      const rB = R * 0.56;
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.26);
      const SEG = 48;
      for (let i = 0; i < SEG; i++) {
        const a   = (TAU / SEG) * i;
        const lit = Math.sin(t * 1.4 + i * 0.45) > 0.45;
        ctx.strokeStyle = lit ? C1(0.80) : C2(0.20);
        ctx.lineWidth   = lit ? 2.8 : 1.1;
        if (lit) { ctx.shadowBlur = 6; ctx.shadowColor = C1(0.7); }
        ctx.beginPath(); ctx.arc(0, 0, rB, a, a + TAU/SEG - 0.06); ctx.stroke();
        ctx.shadowBlur = 0;
      }
      ctx.restore();

      const rC = R * 0.38;
      ctx.strokeStyle = C2(0.30); ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(cx, cy, rC, 0, TAU); ctx.stroke();
      const arcC = -Math.PI/2 + t * 0.55;
      ctx.shadowBlur = 14; ctx.shadowColor = C1(0.9);
      ctx.strokeStyle = C1(0.88); ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(cx, cy, rC, arcC, arcC + Math.PI * 0.85); ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.08);
      for (let i = 0; i < 8; i++) {
        const a = (TAU / 8) * i;
        ctx.strokeStyle = C2(0.16); ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * rC, Math.sin(a) * rC);
        ctx.lineTo(Math.cos(a) * rA, Math.sin(a) * rA);
        ctx.stroke();
        const pulse = 0.5 + 0.5 * Math.sin(t * 2 + i);
        ctx.shadowBlur = 6 * pulse; ctx.shadowColor = C1(pulse);
        ctx.fillStyle = C1(0.60 + 0.30 * pulse);
        ctx.beginPath(); ctx.arc(Math.cos(a)*rC, Math.sin(a)*rC, 2.5, 0, TAU); ctx.fill();
        ctx.fillStyle = C2(0.35);
        ctx.beginPath(); ctx.arc(Math.cos(a)*rA, Math.sin(a)*rA, 2, 0, TAU); ctx.fill();
        ctx.shadowBlur = 0;
      }
      ctx.restore();
    };

    // ── Arc reactor core ───────────────────────────────────────────────────────
    const drawCore = () => {
      const cR = R * 0.19;

      ctx.shadowBlur = 28; ctx.shadowColor = C1(0.75);
      ctx.strokeStyle = C1(0.65); ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(cx, cy, cR, 0, TAU); ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.75);
      for (let i = 0; i < 6; i++) {
        const a   = (TAU / 6) * i;
        const al  = 0.38 + 0.28 * Math.abs(Math.sin(t * 1.8 + i));
        ctx.strokeStyle = C1(al); ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * cR * 0.28, Math.sin(a) * cR * 0.28);
        ctx.lineTo(Math.cos(a + Math.PI/6) * cR * 0.86, Math.sin(a + Math.PI/6) * cR * 0.86);
        ctx.lineTo(Math.cos(a - Math.PI/6) * cR * 0.86, Math.sin(a - Math.PI/6) * cR * 0.86);
        ctx.closePath(); ctx.stroke();
      }
      ctx.restore();

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-t * 1.1);
      ctx.strokeStyle = C2(0.50); ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.arc(0, 0, cR * 0.62, 0, TAU); ctx.stroke();
      ctx.setLineDash([]); ctx.restore();

      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, cR * 0.40);
      g.addColorStop(0, WH(0.92));
      g.addColorStop(0.45, C1(0.65));
      g.addColorStop(1, C1(0.00));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, cR * 0.40, 0, TAU); ctx.fill();

      ctx.shadowBlur = 22; ctx.shadowColor = WH(0.9);
      ctx.strokeStyle = WH(0.90); ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(cx, cy, cR * 0.20, 0, TAU); ctx.stroke();
      ctx.shadowBlur = 0;
    };

    // ── 8 data labels around main ring ─────────────────────────────────────────
    const LABEL_KEYS = ["CPU","MEM","NET","LAT","PROC","VEC","SYN","I/O"];
    let labelVals = LABEL_KEYS.map(() => "---");
    const updateLabels = () => {
      labelVals = [
        `${(30+Math.sin(t*0.7)*20).toFixed(1)}%`,
        `${(55+Math.cos(t*0.5)*15).toFixed(1)}%`,
        `${(Math.abs(Math.sin(t*1.1))*840).toFixed(0)}KB`,
        `${(12+Math.abs(Math.sin(t*2.1))*8).toFixed(0)}ms`,
        `${(70+Math.sin(t*0.9)*20).toFixed(0)}`,
        `1536`,
        `OK`,
        `${(Math.abs(Math.cos(t*0.8))*520).toFixed(0)}MB`,
      ];
    };

    const drawRingLabels = () => {
      updateLabels();
      const lr = R * 1.14;
      ctx.font = `500 9px "JetBrains Mono", monospace`;
      LABEL_KEYS.forEach((key, i) => {
        const a  = (TAU / 8) * i - Math.PI / 2;
        const lx = cx + Math.cos(a) * lr;
        const ly = cy + Math.sin(a) * lr;
        ctx.textAlign = "center";
        ctx.fillStyle = C2(0.40);
        ctx.fillText(key, lx, ly - 7);
        ctx.fillStyle = HL(0.70);
        ctx.fillText(labelVals[i], lx, ly + 4);
      });
    };

    // ── Panel TL: 4 arc gauges ─────────────────────────────────────────────────
    const drawTLPanel = (px: number, py: number) => {
      const pw = 168, ph = 132;
      brackets(px, py, pw, ph);
      ctx.fillStyle = C2(0.38); ctx.font = `600 8px "JetBrains Mono", monospace`;
      ctx.textAlign = "left"; ctx.fillText("SYSTEM LOAD", px + 6, py + 13);

      const positions: [number, number][] = [
        [px+34, py+52], [px+90, py+52], [px+146, py+52],
        [px+62,  py+102],
      ];
      const gR = 20;
      data.tl.arcs.forEach((v, i) => {
        data.tl.arcs[i] += (data.tl.targets[i] - v) * 0.018;
        const [gx, gy] = positions[i];
        ctx.strokeStyle = C3(0.18); ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(gx, gy, gR, Math.PI*0.65, Math.PI*2.35); ctx.stroke();
        const fe = Math.PI*0.65 + Math.PI*1.7 * data.tl.arcs[i];
        ctx.shadowBlur = 7; ctx.shadowColor = C1(0.8);
        ctx.strokeStyle = C1(0.85); ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(gx, gy, gR, Math.PI*0.65, fe); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = HL(0.75); ctx.font = `600 8px "JetBrains Mono", monospace`;
        ctx.textAlign = "center";
        ctx.fillText((data.tl.arcs[i]*100).toFixed(0), gx, gy+3);
      });
      const labels = ["ALG","MEM","NET","GPU"];
      labels.forEach((lbl, i) => {
        const by = py + 28 + i * 22;
        const fill = 0.25 + 0.65 * Math.abs(Math.sin(t*0.6+i*0.8));
        ctx.fillStyle = C3(0.14); ctx.fillRect(px+100, by, 58, 4);
        ctx.shadowBlur = 3; ctx.shadowColor = C1(0.7);
        ctx.fillStyle = C1(0.70); ctx.fillRect(px+100, by, 58*fill, 4);
        ctx.shadowBlur = 0;
        ctx.fillStyle = C2(0.40); ctx.font = `500 8px "JetBrains Mono", monospace`;
        ctx.textAlign = "left"; ctx.fillText(lbl, px+100, by-3);
      });
    };

    // ── Panel TR: large dial + mini bars ──────────────────────────────────────
    const drawTRPanel = (px: number, py: number) => {
      const pw = 168, ph = 132;
      brackets(px, py, pw, ph);
      ctx.fillStyle = C2(0.38); ctx.font = `600 8px "JetBrains Mono", monospace`;
      ctx.textAlign = "left"; ctx.fillText("CORE STATUS", px + 6, py + 13);

      data.tr.value += (data.tr.target - data.tr.value) * 0.018;
      const dR = 44, dCx = px + pw*0.62, dCy = py + ph*0.58;
      const gs = Math.PI*1.12, ge = Math.PI*1.88;
      const gv = gs + (ge - gs) * data.tr.value;

      ctx.strokeStyle = C3(0.18); ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(dCx, dCy, dR, gs, ge); ctx.stroke();
      ctx.shadowBlur = 10; ctx.shadowColor = C1(0.85);
      ctx.strokeStyle = C1(0.88); ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(dCx, dCy, dR, gs, gv); ctx.stroke();
      ctx.shadowBlur = 0;

      for (let i = 0; i <= 10; i++) {
        const a  = gs + (ge - gs) * (i / 10);
        const lg = i % 2 === 0;
        ctx.strokeStyle = C2(lg ? 0.52 : 0.24); ctx.lineWidth = lg ? 1.2 : 0.7;
        ctx.beginPath();
        ctx.moveTo(dCx + Math.cos(a)*(dR-5),  dCy + Math.sin(a)*(dR-5));
        ctx.lineTo(dCx + Math.cos(a)*(dR+(lg?9:4)), dCy + Math.sin(a)*(dR+(lg?9:4)));
        ctx.stroke();
      }
      ctx.fillStyle = WH(0.92); ctx.font = `700 17px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.fillText((data.tr.value*100).toFixed(0), dCx, dCy+6);
      ctx.fillStyle = C2(0.50); ctx.font = `400 7px "JetBrains Mono", monospace`;
      ctx.fillText("%", dCx, dCy+17);

      ctx.shadowBlur = 8; ctx.shadowColor = WH(0.9);
      ctx.strokeStyle = WH(0.88); ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(dCx, dCy);
      ctx.lineTo(dCx + Math.cos(gv)*(dR-10), dCy + Math.sin(gv)*(dR-10)); ctx.stroke();
      ctx.shadowBlur = 0;

      for (let i = 0; i < 5; i++) {
        const by = py + 24 + i * 22;
        const fill = 0.2 + 0.7 * Math.abs(Math.sin(t*0.8+i*0.7));
        ctx.fillStyle = C3(0.14); ctx.fillRect(px+7, by, 52, 4);
        ctx.shadowBlur = 3; ctx.shadowColor = C1(0.7);
        ctx.fillStyle = i%2===0 ? C1(0.72) : C2(0.55);
        ctx.fillRect(px+7, by, 52*fill, 4); ctx.shadowBlur = 0;
      }
    };

    // ── Panel BL: waveform + bar graph ────────────────────────────────────────
    const drawBLPanel = (px: number, py: number) => {
      const pw = 168, ph = 112;
      brackets(px, py, pw, ph);
      ctx.fillStyle = C2(0.38); ctx.font = `600 8px "JetBrains Mono", monospace`;
      ctx.textAlign = "left"; ctx.fillText("SIGNAL ANALYSIS", px + 6, py + 13);

      ctx.shadowBlur = 7; ctx.shadowColor = C1(0.75);
      ctx.strokeStyle = C1(0.72); ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (let x2 = 0; x2 <= pw - 14; x2++) {
        const xn = x2 / (pw - 14);
        const yv = (py + ph*0.48) + Math.sin(xn*Math.PI*7 + t*3.2) * 14 * Math.sin(xn*Math.PI);
        x2 === 0 ? ctx.moveTo(px+7+x2, yv) : ctx.lineTo(px+7+x2, yv);
      }
      ctx.stroke(); ctx.shadowBlur = 0;

      data.bl.bars.forEach((v, i) => {
        data.bl.bars[i] += (data.bl.targets[i] - v) * 0.015;
        const bx  = px + 12 + i * (pw / 5.8);
        const bht = (ph * 0.32) * data.bl.bars[i];
        const lit = Math.sin(t*1.3+i*0.9) > 0.55;
        ctx.shadowBlur = lit ? 5 : 0; ctx.shadowColor = C1(0.8);
        ctx.fillStyle = lit ? C1(0.85) : C2(0.40);
        ctx.fillRect(bx, py+ph-10-bht, pw/7.5, bht);
        ctx.shadowBlur = 0;
      });
    };

    // ── Panel BR: gauge + data grid ───────────────────────────────────────────
    const drawBRPanel = (px: number, py: number) => {
      const pw = 168, ph = 112;
      brackets(px, py, pw, ph);
      ctx.fillStyle = C2(0.38); ctx.font = `600 8px "JetBrains Mono", monospace`;
      ctx.textAlign = "left"; ctx.fillText("CORE METRICS", px + 6, py + 13);

      data.br.value += (data.br.target - data.br.value) * 0.015;
      const gR = 34, gCx = px+52, gCy = py+ph*0.60;
      const gs = Math.PI*1.18, ge = Math.PI*1.82;
      const gv = gs + (ge - gs) * (data.br.value / 100);

      ctx.strokeStyle = C3(0.18); ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(gCx, gCy, gR, gs, ge); ctx.stroke();
      ctx.shadowBlur = 10; ctx.shadowColor = C1(0.85);
      ctx.strokeStyle = C1(0.88); ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(gCx, gCy, gR, gs, gv); ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.shadowBlur = 8; ctx.shadowColor = WH(0.85);
      ctx.strokeStyle = WH(0.88); ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(gCx, gCy);
      ctx.lineTo(gCx + Math.cos(gv)*(gR-8), gCy + Math.sin(gv)*(gR-8)); ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = WH(0.90); ctx.font = `700 14px "JetBrains Mono", monospace`;
      ctx.textAlign = "center";
      ctx.fillText(data.br.value.toFixed(0), gCx, gCy+5);

      for (let i = 0; i < 5; i++) {
        const ry  = py + 24 + i * 18;
        const fill = 0.18 + 0.72 * Math.abs(Math.sin(t*0.75+i*1.2));
        ctx.fillStyle = C3(0.14); ctx.fillRect(px+pw-50, ry, 40, 4);
        ctx.fillStyle = i%2===0 ? C1(0.72) : C2(0.52);
        ctx.fillRect(px+pw-50, ry, 40*fill, 4);
      }
    };

    // ── LEFT: scrolling process log (bottom-anchored) ─────────────────────────
    const drawLeftConsole = (px: number, py: number, pw: number, ph: number) => {
      if (ph < 60) return;
      brackets(px, py, pw, ph, 0.42);

      // Subtle background tint
      ctx.fillStyle = C3(0.03);
      ctx.fillRect(px + 1, py + 1, pw - 2, ph - 2);

      // ── Header row
      ctx.font = `600 8px "JetBrains Mono", monospace`;
      ctx.fillStyle = C2(0.45);
      ctx.textAlign = "left";  ctx.fillText("PROCESS LOG", px + 6, py + 13);
      const hBlink = Math.sin(t * 4) > 0;
      ctx.fillStyle = hBlink ? C1(0.80) : C3(0.30);
      ctx.textAlign = "right"; ctx.fillText("● LIVE", px + pw - 6, py + 13);

      // Dividers
      ctx.strokeStyle = C3(0.22); ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(px+1, py+17); ctx.lineTo(px+pw-1, py+17); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(px+1, py+ph-15); ctx.lineTo(px+pw-1, py+ph-15); ctx.stroke();

      // ── Update log: new line every ~48 frames
      logTimer++;
      if (logTimer >= 48) {
        logTimer = 0;
        const tpl = LOG_TEMPLATES[ri(0, LOG_TEMPLATES.length)];
        logLines.push(fillTemplate(tpl));
        if (logLines.length > 40) logLines.shift();
      }

      // Lines area
      const lineH   = 11;
      const areaY1  = py + 19;
      const areaY2  = py + ph - 17;
      const areaH   = areaY2 - areaY1;
      const maxLines = Math.floor(areaH / lineH);
      const slice    = logLines.slice(-maxLines);

      // Address counter — increments for each non-indented line
      let addr = 0xA100 + Math.max(0, logLines.length - slice.length);

      ctx.font = `500 7.5px "JetBrains Mono", monospace`;
      slice.forEach((line, i) => {
        // Anchor to bottom: line 0 = oldest = topmost visible
        const fy      = areaY2 - (slice.length - 1 - i) * lineH;
        const isLast  = i === slice.length - 1;
        const ageFrac = i / Math.max(slice.length - 1, 1);
        const bright  = 0.14 + ageFrac * 0.72;

        if (line.indent > 0) {
          // Sub-item: indented, no address prefix, dimmer
          ctx.fillStyle  = C2(bright * 0.65);
          ctx.textAlign  = "left";
          ctx.fillText(line.text, px + 38, fy);
        } else {
          // Address column
          const addrStr = `${addr.toString(16).toUpperCase()}`;
          addr++;
          ctx.fillStyle = C3(bright * 0.55);
          ctx.textAlign = "left";
          ctx.fillText(addrStr, px + 7, fy);

          // Separator dot
          ctx.fillStyle = C3(bright * 0.35);
          ctx.fillText("›", px + 30, fy);

          // Content
          ctx.fillStyle = isLast ? HL(Math.min(bright + 0.18, 0.95)) : C1(bright * 0.88);
          ctx.fillText(line.text, px + 38, fy);
        }
      });

      // Blinking cursor on the last line (bottom)
      if (slice.length > 0 && Math.sin(t * 9) > 0) {
        const lastLine = slice[slice.length - 1];
        const cursorX  = px + 38 + ctx.measureText(lastLine.text).width + 2;
        ctx.fillStyle  = C1(0.85);
        ctx.fillRect(cursorX, areaY2 - 8, 4, 7);
      }

      // ── Status strip
      ctx.font = `500 7px "JetBrains Mono", monospace`;
      ctx.fillStyle = C3(0.40);
      ctx.textAlign = "left";
      ctx.fillText(`LINES: ${logLines.length.toString().padStart(4, "0")}`, px + 6, py + ph - 5);
      ctx.fillStyle = C2(0.32);
      ctx.textAlign = "right";
      ctx.fillText(`0x${(0xA100 + logLines.length).toString(16).toUpperCase()}`, px + pw - 6, py + ph - 5);
    };

// ── Scan line ──────────────────────────────────────────────────────────────
    const drawScan = () => {
      scanY = (scanY + 0.55) % H;
      const g = ctx.createLinearGradient(0, scanY-28, 0, scanY+28);
      g.addColorStop(0,   C1(0));
      g.addColorStop(0.5, C1(0.028));
      g.addColorStop(1,   C1(0));
      ctx.fillStyle = g;
      ctx.fillRect(0, scanY-28, W, 56);
    };

    // ── Main loop ──────────────────────────────────────────────────────────────
    const draw = () => {
      t += 0.008;
      ctx.clearRect(0, 0, W, H);

      if (++refreshTimer > 200) { refreshTimer = 0; refreshData(); }

      drawHexGrid();
      drawOuterDecor();
      drawMainRing();
      drawRadar();
      drawInnerRings();
      drawCore();
      drawRingLabels();

      const m = 16;
      const cornerH_top = 148; // 16 + 132
      const cornerH_bot = 128; // H - height of BL/BR
      const sideGap = 12;
      const sidePanelY  = cornerH_top + sideGap;
      const sidePanelH  = H - cornerH_top - cornerH_bot - sideGap * 2;
      const sidePanelW  = 168;

      drawTLPanel(m, m);
      drawTRPanel(W - 184, m);
      drawBLPanel(m, H - cornerH_bot);
      drawBRPanel(W - 184, H - cornerH_bot);

      // Side panels — only if enough vertical space
      if (sidePanelH > 80) {
        drawLeftConsole(m, sidePanelY, sidePanelW, sidePanelH);
      }

      drawScan();
      animId = requestAnimationFrame(draw);
    };

    const resize = () => {
      W = canvas.width  = canvas.offsetWidth;
      H = canvas.height = canvas.offsetHeight;
      R = Math.min(W, H) * 0.335;
      cx = W * 0.5; cy = H * 0.5;
      scanY = 0;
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
