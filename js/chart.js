/**
 * Lightweight zero-dependency SVG trend chart & gauge for 60fps mobile performance.
 */
import { evaluateSugarStatus } from "./db.js";

const STATUS_COLORS = {
  green: "#22c55e",
  yellow: "#eab308",
  red: "#ef4444",
  neutral: "#14b8a6"
};

function shortDateLabel(dateKey) {
  if (!dateKey || dateKey.length < 10) return dateKey || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = Number(dateKey.slice(5, 7)) - 1;
  const d = Number(dateKey.slice(8, 10));
  return `${d} ${months[m] || ""}`.trim();
}

export function renderSugarChartSvg(readings, ranges) {
  if (!readings.length) {
    return "";
  }

  const sorted = [...readings].sort((a, b) => (a.dateTime || "").localeCompare(b.dateTime || ""));
  const width = 520;
  const height = 220;
  const padLeft = 46;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const values = sorted.map((r) => Number(r.value));
  const rangeTop = ranges?.greenMax != null ? ranges.greenMax : -Infinity;
  const rangeBot = ranges?.greenMin != null ? ranges.greenMin : Infinity;
  const minV = Math.max(0, Math.min(...values, rangeBot) - 18);
  const maxV = Math.max(...values, rangeTop) + 18;
  const spanV = Math.max(40, maxV - minV);

  const getX = (i) =>
    sorted.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (sorted.length - 1)) * plotW;
  const getY = (val) => padTop + plotH - ((val - minV) / spanV) * plotH;

  // 3 clean horizontal grid lines
  const ticks = [Math.round(minV), Math.round(minV + spanV / 2), Math.round(maxV)];
  const gridLines = ticks
    .map((tick) => {
      const y = getY(tick).toFixed(1);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="rgba(148,163,184,0.24)" stroke-width="1.2" stroke-dasharray="4 4"/>
        <text x="${padLeft - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="13" font-weight="600" fill="#94a3b8">${tick}</text>
      `;
    })
    .join("");

  // Shaded target range band
  let rangeBand = "";
  if (ranges && ranges.greenMin !== null && ranges.greenMax !== null) {
    const yTop = Math.max(padTop, Math.min(padTop + plotH, getY(ranges.greenMax)));
    const yBot = Math.max(padTop, Math.min(padTop + plotH, getY(ranges.greenMin)));
    if (yBot > yTop) {
      rangeBand = `
        <rect x="${padLeft}" y="${yTop.toFixed(1)}" width="${plotW}" height="${(yBot - yTop).toFixed(1)}" rx="4" fill="rgba(34, 197, 94, 0.14)"/>
        <line x1="${padLeft}" y1="${yTop.toFixed(1)}" x2="${width - padRight}" y2="${yTop.toFixed(1)}" stroke="rgba(34, 197, 94, 0.4)" stroke-width="1" stroke-dasharray="3 3"/>
        <line x1="${padLeft}" y1="${yBot.toFixed(1)}" x2="${width - padRight}" y2="${yBot.toFixed(1)}" stroke="rgba(34, 197, 94, 0.4)" stroke-width="1" stroke-dasharray="3 3"/>
      `;
    }
  }

  const coords = sorted.map((r, i) => ({
    x: getX(i),
    y: getY(Number(r.value)),
    r
  }));

  const pointsAttr = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  let areaPoly = "";
  if (coords.length > 1) {
    const baseY = (padTop + plotH).toFixed(1);
    const areaPts = `${coords[0].x.toFixed(1)},${baseY} ${pointsAttr} ${coords[coords.length - 1].x.toFixed(1)},${baseY}`;
    areaPoly = `<polygon points="${areaPts}" fill="url(#sugarAreaGrad)" />`;
  }

  const circles = coords
    .map(({ x, y, r }) => {
      const status = evaluateSugarStatus(Number(r.value), ranges);
      const color = STATUS_COLORS[status] || STATUS_COLORS.neutral;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" fill="${color}" stroke="#0f172a" stroke-width="1.5"><title>${r.dateKey}: ${r.value} mg/dL</title></circle>`;
    })
    .join("");

  const firstLabel = shortDateLabel(sorted[0].dateKey);
  const lastLabel = shortDateLabel(sorted[sorted.length - 1].dateKey);
  const midLabel = sorted.length >= 4 ? shortDateLabel(sorted[Math.floor(sorted.length / 2)].dateKey) : "";

  return `
    <svg viewBox="0 0 ${width} ${height}" style="width:100%; height:auto; display:block;" role="img" aria-label="Sugar readings trend chart">
      <defs>
        <linearGradient id="sugarAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#14b8a6" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#14b8a6" stop-opacity="0.0"/>
        </linearGradient>
      </defs>
      ${rangeBand}
      ${gridLines}
      ${areaPoly}
      <polyline class="chart-line-anim" fill="none" stroke="#14b8a6" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${pointsAttr}"/>
      ${circles}
      <text x="${padLeft}" y="${height - 8}" text-anchor="start" font-size="13" font-weight="600" fill="#94a3b8">${firstLabel}</text>
      ${midLabel ? `<text x="${padLeft + plotW / 2}" y="${height - 8}" text-anchor="middle" font-size="13" font-weight="600" fill="#94a3b8">${midLabel}</text>` : ""}
      ${sorted.length > 1 ? `<text x="${width - padRight}" y="${height - 8}" text-anchor="end" font-size="13" font-weight="600" fill="#94a3b8">${lastLabel}</text>` : ""}
    </svg>
  `;
}

/**
 * Lightweight semi-circular SVG gauge for average blood sugar (zero-lag on older phones).
 */
export function renderSugarGaugeSvg(avgValue, ranges, labelText = "Average") {
  if (typeof avgValue !== "number" || Number.isNaN(avgValue)) {
    return `<div class="muted" style="padding:8px 0;">No readings yet for gauge.</div>`;
  }
  const minVal = 40;
  const maxVal = Math.max(300, (ranges?.redHigh ?? 250) + 40);
  const clamped = Math.max(minVal, Math.min(maxVal, avgValue));
  const pct = (clamped - minVal) / (maxVal - minVal);
  const angle = Math.PI * (1 - pct);
  const cx = 130;
  const cy = 122;
  const r = 92;
  const dotX = (cx + r * Math.cos(angle)).toFixed(1);
  const dotY = (cy - r * Math.sin(angle)).toFixed(1);

  return `
    <svg viewBox="0 0 260 148" width="220" height="124" role="img" aria-label="${labelText}: ${Math.round(avgValue)} mg/dL">
      <path d="M 38 122 A 92 92 0 0 1 112 32" fill="none" stroke="#0ea5e9" stroke-width="15" stroke-linecap="round" opacity="0.88" />
      <path d="M 120 30 A 92 92 0 0 1 190 52" fill="none" stroke="#f59e0b" stroke-width="15" stroke-linecap="round" opacity="0.88" />
      <path d="M 198 60 A 92 92 0 0 1 222 122" fill="none" stroke="#ef4444" stroke-width="15" stroke-linecap="round" opacity="0.88" />
      <circle cx="${dotX}" cy="${dotY}" r="9" fill="#ffffff" stroke="#0f172a" stroke-width="3.5" />
      <text x="${cx}" y="102" text-anchor="middle" font-size="32" font-weight="800" fill="currentColor">${Math.round(avgValue)}</text>
      <text x="${cx}" y="122" text-anchor="middle" font-size="13" font-weight="600" fill="#94a3b8">mg/dL · ${labelText}</text>
    </svg>
  `;
}
