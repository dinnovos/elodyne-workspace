import { useEffect, useRef } from "react";

const FG  = "rgba(160,160,165,";
const AC  = "rgba(160,160,165,";
const HL  = "rgba(180,180,185,";
const DIM = "rgba(130,130,135,";

const CONSOLE_LINES: string[] = [
  "[THINK]  analyzing user intent...",
  "[MEMORY] querying episodic store",
  "[MEMORY] found 4 relevant facts",
  "[TOOL]   web_search(\"market trends\")",
  "[FETCH]  GET api.data.io/v2/latest",
  "[OK]     200 · 218ms · 3.1kb",
  "[THINK]  cross-referencing entities",
  "[TOOL]   remember(key=\"user_pref\")",
  "[OK]     memory written · conf 0.91",
  "[THINK]  ranking candidate responses",
  "[OUTPUT] generating final answer...",
  "[SCHED]  next sync in 3600s",
  "[TOOL]   file_read(\"config.yaml\")",
  "[OK]     parsed 42 keys",
  "[MEMORY] embedding span #2847",
  "[OK]     vector stored · dim 1536",
  "[THINK]  detecting intent shift",
  "[TOOL]   notify(user, priority=low)",
  "[OK]     notification queued",
  "[FETCH]  GET /api/v1/sessions",
  "[OK]     200 · 31ms · 14 sessions",
  "[THINK]  consolidating working mem",
  "[MEMORY] pruning low-salience facts",
  "[OK]     12 facts retained",
  "[TOOL]   http_request(POST /hook)",
  "[OK]     200 · hmac verified",
  "[THINK]  re-ranking skill index",
  "[OK]     84 skills active",
  "[MEMORY] entity graph: 203 nodes",
  "[THINK]  budget check: 0.0041 usd",
  "[SCHED]  heartbeat ok · uptime 4h",
  "[TOOL]   clipboard.read()",
  "[OK]     52 bytes · text/plain",
  "[THINK]  inferring user context...",
  "[MEMORY] temporal link: +2 edges",
  "[OK]     confidence delta +0.07",
];

// Simplified world-map dot cloud (lon/lat pairs, normalized -1..1)
const MAP_DOTS: [number, number][] = (() => {
  const pts: [number, number][] = [];
  // North America
  for (let i = 0; i < 60; i++) pts.push([-0.85 + Math.random()*0.35, 0.15 + Math.random()*0.40]);
  // South America
  for (let i = 0; i < 40; i++) pts.push([-0.65 + Math.random()*0.20, -0.50 + Math.random()*0.45]);
  // Europe
  for (let i = 0; i < 35; i++) pts.push([-0.05 + Math.random()*0.20,  0.30 + Math.random()*0.30]);
  // Africa
  for (let i = 0; i < 50; i++) pts.push([-0.05 + Math.random()*0.20, -0.40 + Math.random()*0.65]);
  // Asia
  for (let i = 0; i < 80; i++) pts.push([ 0.15 + Math.random()*0.55,  0.05 + Math.random()*0.55]);
  // Oceania
  for (let i = 0; i < 20; i++) pts.push([ 0.60 + Math.random()*0.20, -0.40 + Math.random()*0.25]);
  return pts;
})();

export function JarvisBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId = 0, t = 0;
    let W = 0, H = 0;

    // ── Console typewriter state ───────────────────────────────────────────────
    interface ConLine { text: string; shown: number; y: number; done: boolean }
    let conLines: ConLine[] = [];
    let conMsgIdx = 0, typeTimer = 0, scrollLeft = 0;
    const TYPE_SPD = 2, LINE_H = 12, PAUSE = 20, SCROLL_STEP = 1.6;

    const nextMsg = () => CONSOLE_LINES[conMsgIdx++ % CONSOLE_LINES.length];

    // ── Scrolling data columns (top-center panel) ──────────────────────────────
    interface DataCol { rows: string[]; offset: number; speed: number }
    let dataCols: DataCol[] = [];

    // ── Data table rows ────────────────────────────────────────────────────────
    let midTable:  string[][] = [];
    let botTable:  string[][] = [];
    let rightCols: string[][] = [];

    // ── Bar chart + bell curve ─────────────────────────────────────────────────
    let barH: number[] = [];
    let barTarget: number[] = [];

    // ── Globe ─────────────────────────────────────────────────────────────────
    let globeAngle = 0;

    // ── Scan line ─────────────────────────────────────────────────────────────
    let scanY = 0;

    // ── Helpers ───────────────────────────────────────────────────────────────
    const ri  = (a: number, b: number) => Math.floor(a + Math.random() * (b - a));
    const rn  = (d: number) => String(ri(0, Math.pow(10, d))).padStart(d, "0");
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);

    const panelRect = (x: number, y: number, w: number, h: number, ao = 0.20) => {
      ctx.strokeStyle = `${FG}${ao})`;
      ctx.lineWidth = 0.7;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      // corner brackets
      const s = 10, bo = ao + 0.15;
      ctx.strokeStyle = `${HL}${bo})`;
      ctx.lineWidth = 1.2;
      const corners: [number, number, number, number][] = [
        [x, y, 1, 1], [x+w, y, -1, 1], [x, y+h, 1, -1], [x+w, y+h, -1, -1],
      ];
      corners.forEach(([cx, cy, dx, dy]) => {
        ctx.beginPath();
        ctx.moveTo(cx + dx * s, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + dy * s);
        ctx.stroke();
      });
    };

    const panelLabel = (x: number, y: number, label: string) => {
      ctx.font = `500 8px "JetBrains Mono", monospace`;
      ctx.fillStyle = `${DIM}0.55)`;
      ctx.textAlign = "left";
      ctx.fillText(label, x + 4, y - 3);
    };

    // ── Build / reset scene ────────────────────────────────────────────────────
    const buildScene = () => {
      scanY = 0;
      globeAngle = 0;

      // Data columns: 5 cols × 40 rows of random numbers
      dataCols = Array.from({ length: 5 }, (_, i) => ({
        rows:  Array.from({ length: 40 }, () => rn(ri(8, 11))),
        offset: 0,
        speed:  0.18 + i * 0.06,
      }));

      midTable  = Array.from({ length: 12 }, () => [rn(10), rn(2), rn(10), rn(10), rn(10)]);
      botTable  = Array.from({ length: 5  }, () => Array.from({ length: 8 }, () => rn(10)));
      rightCols = Array.from({ length: 6  }, () => Array.from({ length: 18 }, () => rn(10)));

      barH      = Array.from({ length: 22 }, () => rnd(0.1, 0.9));
      barTarget = Array.from({ length: 22 }, () => rnd(0.1, 0.9));

      // Pre-fill console
      conLines = [];
      conMsgIdx = 0; scrollLeft = 0;
      const conRows = Math.floor(H * 0.22 / LINE_H);
      for (let i = 0; i < conRows; i++) {
        const msg = nextMsg();
        conLines.push({ text: msg, shown: msg.length, y: H * 0.05 + LINE_H * (i + 1), done: true });
      }
      conLines.push({ text: nextMsg(), shown: 0, y: H * 0.05 + LINE_H * (conRows + 1), done: false });
      typeTimer = TYPE_SPD;
    };

    // ── Draw: background fill ──────────────────────────────────────────────────
    const drawBg = () => {
      ctx.clearRect(0, 0, W, H);
      // subtle grid
      ctx.strokeStyle = `${FG}0.06)`;
      ctx.lineWidth = 0.5;
      const G = 40;
      for (let x = 0; x < W; x += G) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y < H; y += G) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    };

    // ── Draw: progress bars (top-left) ────────────────────────────────────────
    const drawProgressPanel = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "SYSTEM PARAMETERS");
      panelRect(px, py, pw, ph);
      const rows = 5;
      const rowH = ph / (rows + 1);
      const bw = pw * 0.55, bx = px + pw * 0.36, barHt = 4;
      const labels = ["PROC LOAD", "MEMORY  ", "NETWORK ", "RENDER  ", "LATENCY "];
      for (let i = 0; i < rows; i++) {
        const ry = py + rowH * (i + 1);
        const fill = 0.3 + 0.55 * Math.abs(Math.sin(t * (0.3 + i * 0.1) + i));
        const pct  = (fill * 100).toFixed(0) + "%";
        // label
        ctx.fillStyle = `${AC}0.55)`;
        ctx.font = `400 8px "JetBrains Mono", monospace`;
        ctx.textAlign = "left";
        ctx.fillText(labels[i], px + 6, ry + 4);
        // track
        ctx.fillStyle = `${FG}0.08)`;
        ctx.fillRect(bx, ry, bw, barHt);
        // three segments separated
        const seg = bw / 3 - 1;
        [0, 1, 2].forEach(s => {
          const sx = bx + s * (seg + 1.5);
          const sf = Math.min(1, Math.max(0, fill * 3 - s));
          if (sf <= 0) return;
          const grad = ctx.createLinearGradient(sx, 0, sx + seg * sf, 0);
          grad.addColorStop(0, `${AC}0.15)`);
          grad.addColorStop(1, `${AC}0.65)`);
          ctx.fillStyle = grad;
          ctx.fillRect(sx, ry, seg * sf, barHt);
        });
        // value
        ctx.fillStyle = `${HL}0.50)`;
        ctx.font = `400 8px "JetBrains Mono", monospace`;
        ctx.textAlign = "right";
        ctx.fillText(pct, px + pw - 4, ry + 4);
      }
    };

    // ── Draw: console typewriter (left-center panel) ───────────────────────────
    const updateConsole = () => {
      if (scrollLeft > 0) {
        const step = Math.min(scrollLeft, SCROLL_STEP);
        conLines.forEach(l => { l.y -= step; });
        scrollLeft -= step;
        conLines = conLines.filter(l => l.y > 0);
      }
      typeTimer--;
      if (typeTimer <= 0) {
        const cur = conLines[conLines.length - 1];
        if (!cur || cur.done) {
          scrollLeft += LINE_H;
          // panel bottom reference stored in draw
          conLines.push({ text: nextMsg(), shown: 0, y: conLineBottom, done: false });
          typeTimer = TYPE_SPD;
        } else {
          cur.shown++;
          if (cur.shown >= cur.text.length) { cur.done = true; typeTimer = PAUSE; }
          else typeTimer = TYPE_SPD;
        }
      }
    };
    let conLineBottom = 0;

    const drawConsolePanel = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "SYS LOG");
      panelRect(px, py, pw, ph);
      ctx.font = `400 9px "JetBrains Mono", monospace`;
      ctx.textAlign = "left";
      const blink = Math.floor(t * 7) % 2 === 0;
      conLineBottom = py + ph - 6;
      conLines.forEach(l => {
        if (l.y < py + 4 || l.y > py + ph + 2) return;
        const fade = Math.min(1, (l.y - py) / 20);
        const alpha = l.done ? 0.20 * fade : 0.45 * fade;
        ctx.fillStyle = `${AC}${alpha})`;
        const txt = l.text.slice(0, l.shown) + (!l.done && blink ? "█" : "");
        ctx.fillText(txt, px + 5, l.y);
      });
    };

    // ── Draw: scrolling number columns (top-center) ────────────────────────────
    const drawDataColumns = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "DATA STREAM");
      panelRect(px, py, pw, ph);
      ctx.save();
      ctx.rect(px + 1, py + 1, pw - 2, ph - 2);
      ctx.clip();
      const colW = pw / dataCols.length;
      dataCols.forEach((col, ci) => {
        col.offset = (col.offset + col.speed) % LINE_H;
        const cx2 = px + ci * colW + 3;
        ctx.font = `400 9px "JetBrains Mono", monospace`;
        ctx.textAlign = "left";
        for (let ri2 = -1; ri2 * LINE_H < ph + LINE_H; ri2++) {
          const rowIdx = (Math.floor(col.offset / LINE_H) + ri2 + col.rows.length * 10) % col.rows.length;
          const ry = py + ri2 * LINE_H - (col.offset % LINE_H) + LINE_H;
          const distTop = ry - py, distBot = (py + ph) - ry;
          const fade = Math.min(1, Math.min(distTop, distBot) / 20);
          ctx.fillStyle = `${FG}${0.18 * fade})`;
          ctx.fillText(col.rows[rowIdx], cx2, ry);
        }
      });
      ctx.restore();
    };

    // ── Draw: mid-left data table ──────────────────────────────────────────────
    const drawMidTable = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "DATASET ANALYSIS");
      panelRect(px, py, pw, ph);
      // randomly refresh a cell
      if (Math.random() < 0.04) {
        const r = ri(0, midTable.length), c = ri(0, midTable[0].length);
        midTable[r][c] = rn(c === 1 ? 2 : 10);
      }
      const rowH2 = ph / (midTable.length + 1);
      const colW2 = pw / (midTable[0].length + 0.5);
      ctx.font = `400 9px "JetBrains Mono", monospace`;
      midTable.forEach((row, ri2) => {
        row.forEach((cell, ci) => {
          const cx2 = px + 6 + ci * colW2;
          const ry  = py + rowH2 * (ri2 + 1) + 4;
          const isHot = Math.sin(t * 0.7 + ri2 * 0.3 + ci * 0.5) > 0.85;
          ctx.fillStyle = isHot ? `${HL}0.65)` : `${FG}0.22)`;
          ctx.textAlign = "left";
          ctx.fillText(cell, cx2, ry);
        });
        // divider line
        if (ri2 < midTable.length - 1) {
          ctx.strokeStyle = `${FG}0.06)`;
          ctx.lineWidth = 0.5;
          ctx.beginPath(); ctx.moveTo(px + 3, py + rowH2*(ri2+1) + rowH2*0.7); ctx.lineTo(px+pw-3, py+rowH2*(ri2+1)+rowH2*0.7); ctx.stroke();
        }
      });
    };

    // ── Draw: wireframe globe + world map ──────────────────────────────────────
    const drawGlobe = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "GEO NETWORK");
      panelRect(px, py, pw, ph);
      const cx2 = px + pw * 0.42, cy2 = py + ph * 0.5, R = Math.min(pw, ph) * 0.36;
      globeAngle += 0.003;

      // Latitude lines
      ctx.strokeStyle = `${FG}0.08)`;
      ctx.lineWidth = 0.6;
      for (let lat = -75; lat <= 75; lat += 25) {
        const rl = R * Math.cos((lat * Math.PI) / 180);
        const yl = cy2 - R * Math.sin((lat * Math.PI) / 180);
        ctx.beginPath(); ctx.ellipse(cx2, yl, rl, rl * 0.25, 0, 0, Math.PI * 2); ctx.stroke();
      }
      // Longitude lines
      for (let lon = 0; lon < 180; lon += 30) {
        const ang = (lon * Math.PI) / 180 + globeAngle;
        ctx.beginPath();
        ctx.ellipse(cx2, cy2, R * Math.abs(Math.cos(ang)), R, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Outer ring
      ctx.strokeStyle = `${AC}0.30)`;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx2, cy2, R, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `${AC}0.12)`;
      ctx.beginPath(); ctx.arc(cx2, cy2, R * 1.08, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `${AC}0.06)`;
      ctx.beginPath(); ctx.arc(cx2, cy2, R * 1.18, 0, Math.PI * 2); ctx.stroke();

      // World map dots projected on sphere
      MAP_DOTS.forEach(([lon, lat]) => {
        const adjLon = lon + globeAngle / Math.PI;
        const nx2 = Math.cos(lat * Math.PI) * Math.sin(adjLon * Math.PI);
        const ny2 = Math.sin(lat * Math.PI);
        const nz = Math.cos(lat * Math.PI) * Math.cos(adjLon * Math.PI);
        if (nz < -0.1) return; // hidden side
        const sx = cx2 + nx2 * R;
        const sy = cy2 - ny2 * R;
        const brightness = 0.15 + nz * 0.45;
        ctx.fillStyle = `${HL}${brightness})`;
        ctx.beginPath(); ctx.arc(sx, sy, 1.1, 0, Math.PI * 2); ctx.fill();
      });

      // Rotating target ring
      ctx.save();
      ctx.translate(cx2, cy2);
      ctx.rotate(globeAngle * 2);
      ctx.strokeStyle = `${AC}0.25)`;
      ctx.lineWidth = 0.8;
      ctx.setLineDash([4, 6]);
      ctx.beginPath(); ctx.arc(0, 0, R * 0.65, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Metrics on the right side of globe panel
      const mx = px + pw * 0.72;
      const labels2 = ["LAT", "LON", "ALT", "SPD", "HDG", "RNG"];
      const vals2   = [
        (40 + Math.sin(t*0.4)*5).toFixed(4),
        (120 + Math.cos(t*0.3)*8).toFixed(4),
        (850 + Math.sin(t*0.6)*30).toFixed(1)+"m",
        (320 + Math.cos(t*0.5)*15).toFixed(1)+"km/h",
        (270 + Math.sin(t*0.2)*10).toFixed(0)+"°",
        (1842 + Math.cos(t*0.7)*50).toFixed(0)+"km",
      ];
      ctx.font = `400 8px "JetBrains Mono", monospace`;
      labels2.forEach((lbl, i) => {
        const ry = py + ph * 0.18 + i * (ph * 0.13);
        ctx.fillStyle = `${DIM}0.55)`;
        ctx.textAlign = "left";
        ctx.fillText(lbl, mx, ry);
        ctx.fillStyle = `${HL}0.55)`;
        ctx.textAlign = "right";
        ctx.fillText(vals2[i], px + pw - 4, ry);
      });
    };

    // ── Draw: right data columns ───────────────────────────────────────────────
    const drawRightCols = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "MATRIX");
      panelRect(px, py, pw, ph);
      if (Math.random() < 0.06) {
        const r = ri(0, rightCols.length), c = ri(0, rightCols[0].length);
        rightCols[r][c] = rn(10);
      }
      ctx.save();
      ctx.rect(px + 1, py + 1, pw - 2, ph - 2);
      ctx.clip();
      const colW2 = pw / rightCols.length;
      rightCols.forEach((col, ci) => {
        const colX = px + ci * colW2 + 3;
        col.forEach((cell, ri2) => {
          const ry = py + 14 + ri2 * 12;
          if (ry > py + ph - 4) return;
          const hot = Math.sin(t * 0.9 + ri2 * 0.4 + ci * 0.7) > 0.88;
          ctx.font = `400 9px "JetBrains Mono", monospace`;
          ctx.fillStyle = hot ? `${HL}0.65)` : `${FG}0.18)`;
          ctx.textAlign = "left";
          ctx.fillText(cell, colX, ry);
        });
      });
      ctx.restore();
    };

    // ── Draw: bottom wide table ────────────────────────────────────────────────
    const drawBotTable = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "QUERY RESULTS");
      panelRect(px, py, pw, ph);
      if (Math.random() < 0.05) {
        const r = ri(0, botTable.length), c = ri(0, botTable[0].length);
        botTable[r][c] = rn(10);
      }
      const rowH2 = (ph - 12) / (botTable.length + 1);
      const colW2 = pw / (botTable[0].length + 0.4);
      ctx.font = `400 9px "JetBrains Mono", monospace`;
      botTable.forEach((row, ri2) => {
        row.forEach((cell, ci) => {
          const cx2 = px + 4 + ci * colW2;
          const ry  = py + 14 + rowH2 * (ri2 + 0.8);
          const hot = Math.sin(t * 0.6 + ri2 * 0.5 + ci * 0.3) > 0.88;
          ctx.fillStyle = hot ? `${HL}0.65)` : `${FG}0.20)`;
          ctx.textAlign = "left";
          ctx.fillText(cell, cx2, ry);
        });
      });
    };

    // ── Draw: bell curve chart ─────────────────────────────────────────────────
    const drawBellCurve = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "DISTRIBUTION");
      panelRect(px, py, pw, ph);
      const bx = px + 6, bw2 = pw - 12, by = py + ph - 10, bh2 = ph - 20;
      const mu = 0.5 + 0.15 * Math.sin(t * 0.3);
      const sigma = 0.12 + 0.04 * Math.cos(t * 0.5);
      // axis
      ctx.strokeStyle = `${FG}0.18)`;
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(bx, py + 8); ctx.lineTo(bx, by); ctx.lineTo(bx + bw2, by); ctx.stroke();
      // fill
      ctx.beginPath();
      ctx.moveTo(bx, by);
      for (let i = 0; i <= bw2; i++) {
        const xi = i / bw2;
        const gauss = Math.exp(-0.5 * ((xi - mu) / sigma) ** 2);
        ctx.lineTo(bx + i, by - gauss * bh2 * 0.85);
      }
      ctx.lineTo(bx + bw2, by);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, by - bh2, 0, by);
      grad.addColorStop(0, `${AC}0.35)`);
      grad.addColorStop(1, `${AC}0.04)`);
      ctx.fillStyle = grad;
      ctx.fill();
      // line
      ctx.strokeStyle = `${HL}0.60)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= bw2; i++) {
        const xi = i / bw2;
        const gauss = Math.exp(-0.5 * ((xi - mu) / sigma) ** 2);
        i === 0 ? ctx.moveTo(bx + i, by - gauss * bh2 * 0.85) : ctx.lineTo(bx + i, by - gauss * bh2 * 0.85);
      }
      ctx.stroke();
    };

    // ── Draw: bar chart ────────────────────────────────────────────────────────
    const drawBarChart = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "SIGNAL");
      panelRect(px, py, pw, ph);
      const bx = px + 4, bw2 = pw - 8, by = py + ph - 8, bh2 = ph - 16;
      const n = barH.length, bw = bw2 / n - 1;
      barH.forEach((h, i) => {
        barH[i] += (barTarget[i] - h) * 0.04;
        if (Math.abs(barH[i] - barTarget[i]) < 0.01) barTarget[i] = rnd(0.05, 0.95);
        const hh = h * bh2;
        const bright = 0.25 + h * 0.45;
        ctx.fillStyle = `${AC}${bright})`;
        ctx.fillRect(bx + i * (bw + 1), by - hh, bw, hh);
      });
      // baseline
      ctx.strokeStyle = `${FG}0.18)`;
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + bw2, by); ctx.stroke();
    };

    // ── Draw: scan line overlay ────────────────────────────────────────────────
    const drawScan = () => {
      scanY = (scanY + 0.6) % H;
      const sg = ctx.createLinearGradient(0, scanY - 40, 0, scanY + 40);
      sg.addColorStop(0,   `${FG}0)`);
      sg.addColorStop(0.45,`${FG}0.025)`);
      sg.addColorStop(0.5, `${FG}0.05)`);
      sg.addColorStop(0.55,`${FG}0.025)`);
      sg.addColorStop(1,   `${FG}0)`);
      ctx.fillStyle = sg;
      ctx.fillRect(0, scanY - 40, W, 80);
    };

    // ── Top-right circular HUD ─────────────────────────────────────────────────
    const drawHUD = (px: number, py: number, pw: number, ph: number) => {
      panelLabel(px, py, "CORE STATUS");
      panelRect(px, py, pw, ph);
      const cx2 = px + pw * 0.38, cy2 = py + ph * 0.5;
      const R = Math.min(pw, ph) * 0.35;
      // rings
      [1, 0.72, 0.48].forEach((f, i) => {
        ctx.strokeStyle = `${AC}${0.12 + i * 0.05})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath(); ctx.arc(cx2, cy2, R*f, 0, Math.PI*2); ctx.stroke();
      });
      // dashed outer ring
      ctx.save();
      ctx.translate(cx2, cy2);
      ctx.rotate(t * 0.4);
      ctx.strokeStyle = `${FG}0.20)`;
      ctx.lineWidth = 0.8;
      ctx.setLineDash([5, 7]);
      ctx.beginPath(); ctx.arc(0, 0, R * 1.14, 0, Math.PI*2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      // radar sweep
      const sweepEnd = t * 0.8, sweepStart = sweepEnd - Math.PI * 0.5;
      ctx.save();
      ctx.beginPath(); ctx.moveTo(cx2, cy2); ctx.arc(cx2, cy2, R, sweepStart, sweepEnd); ctx.closePath();
      const cg = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, R);
      cg.addColorStop(0, `${AC}0)`);
      cg.addColorStop(1, `${AC}0.10)`);
      ctx.fillStyle = cg; ctx.fill();
      ctx.strokeStyle = `${HL}0.50)`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx2, cy2);
      ctx.lineTo(cx2 + R * Math.cos(sweepEnd), cy2 + R * Math.sin(sweepEnd));
      ctx.stroke();
      ctx.restore();
      // crosshairs
      ctx.strokeStyle = `${AC}0.28)`;
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(cx2 - R, cy2); ctx.lineTo(cx2 + R, cy2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx2, cy2 - R); ctx.lineTo(cx2, cy2 + R); ctx.stroke();
      // status text right of HUD
      const sx = px + pw * 0.65;
      const rows2 = [
        ["PROC", `${(45 + Math.sin(t*0.7)*25).toFixed(1)}%`],
        ["MEM",  `${(58 + Math.cos(t*0.5)*15).toFixed(1)}%`],
        ["NET",  `${(Math.abs(Math.sin(t*1.1))*940).toFixed(0)}KB/s`],
        ["LAT",  `${(14 + Math.abs(Math.sin(t*2))*7).toFixed(0)}ms`],
        ["NODES",`${84 + (Math.floor(t) % 8)}`],
        ["UPTIME","4h 12m"],
      ];
      ctx.font = `400 8px "JetBrains Mono", monospace`;
      rows2.forEach(([k, v], i) => {
        const ry = py + ph * 0.18 + i * (ph / 7.5);
        ctx.fillStyle = `${DIM}0.55)`; ctx.textAlign = "left";  ctx.fillText(k, sx, ry);
        ctx.fillStyle = `${HL}0.55)`; ctx.textAlign = "right"; ctx.fillText(v, px + pw - 4, ry);
      });
    };

    // ── Main draw loop ─────────────────────────────────────────────────────────
    const draw = () => {
      t += 0.007;
      drawBg();

      const pad = W * 0.012;
      const col1w = W * 0.30, col2w = W * 0.34, col3w = W * 0.32;
      const col1x = pad, col2x = col1x + col1w + pad, col3x = col2x + col2w + pad;

      const row1h = H * 0.27, row2h = H * 0.36, row3h = H * 0.28;
      const row1y = pad, row2y = row1y + row1h + pad, row3y = row2y + row2h + pad;

      // Top row
      drawProgressPanel(col1x, row1y, col1w - pad, row1h - pad);
      drawDataColumns   (col2x, row1y, col2w - pad, row1h - pad);
      drawHUD           (col3x, row1y, col3w - pad, row1h - pad);

      // Mid row
      drawMidTable  (col1x, row2y, col1w - pad, row2h - pad);
      drawGlobe     (col2x, row2y, col2w - pad, row2h - pad);
      drawRightCols (col3x, row2y, col3w - pad * 3, row2h - pad);

      // Bot row
      drawBotTable  (col1x, row3y, col1w + col2w - pad, row3h - pad);
      drawBellCurve (col3x, row3y, (col3w - pad * 2) * 0.54, row3h - pad);
      drawBarChart  (col3x + (col3w - pad * 2) * 0.56 + pad, row3y, (col3w - pad * 2) * 0.44, row3h - pad);

      // Console overlay on left-mid panel (drawn on top)
      drawConsolePanel(col1x, row2y, col1w - pad, row2h - pad);
      updateConsole();

      drawScan();

      animId = requestAnimationFrame(draw);
    };

    // ── Resize ─────────────────────────────────────────────────────────────────
    const resize = () => {
      W = canvas.width  = canvas.offsetWidth;
      H = canvas.height = canvas.offsetHeight;
      buildScene();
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
      style={{
        position: "absolute", inset: 0,
        width: "100%", height: "100%",
        pointerEvents: "none", zIndex: 0,
      }}
    />
  );
}
