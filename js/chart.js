/**
 * Simple zero-dependency SVG line chart for 7-day / 30-day sugar readings.
 */
import { evaluateSugarStatus } from "./db.js";

const STATUS_COLORS = {
  green: "#15803d",
  yellow: "#ca8a04",
  red: "#b91c1c",
  neutral: "#0f766e"
};

export function renderSugarChartSvg(readings, ranges) {
  if (!readings.length) {
    return "";
  }

  const sorted = [...readings].sort((a, b) => (a.dateTime || "").localeCompare(b.dateTime || ""));
  const width = 540;
  const height = 240;
  const padLeft = 52;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const values = sorted.map((r) => Number(r.value));
  const minV = Math.max(0, Math.min(...values) - 20);
  const maxV = Math.max(...values) + 20;
  const spanV = Math.max(40, maxV - minV);

  const getX = (i) =>
    sorted.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (sorted.length - 1)) * plotW;
  const getY = (val) => padTop + plotH - ((val - minV) / spanV) * plotH;

  // Grid lines (3 horizontal)
  const ticks = [Math.round(minV), Math.round(minV + spanV / 2), Math.round(maxV)];
  const gridLines = ticks
    .map((tick) => {
      const y = getY(tick).toFixed(1);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="4 4"/>
        <text x="${padLeft - 8}" y="${Number(y) + 5}" text-anchor="end" font-size="14" font-weight="700" fill="#334155">${tick}</text>
      `;
    })
    .join("");

  // Green range band if set
  let rangeBand = "";
  if (ranges && ranges.greenMin !== null && ranges.greenMax !== null) {
    const yTop = Math.max(padTop, Math.min(padTop + plotH, getY(ranges.greenMax)));
    const yBot = Math.max(padTop, Math.min(padTop + plotH, getY(ranges.greenMin)));
    if (yBot > yTop) {
      rangeBand = `<rect x="${padLeft}" y="${yTop.toFixed(1)}" width="${plotW}" height="${(yBot - yTop).toFixed(1)}" fill="#dcfce7" opacity="0.65"/>`;
    }
  }

  const pointsAttr = sorted
    .map((r, i) => `${getX(i).toFixed(1)},${getY(Number(r.value)).toFixed(1)}`)
    .join(" ");

  const circles = sorted
    .map((r, i) => {
      const cx = getX(i).toFixed(1);
      const cy = getY(Number(r.value)).toFixed(1);
      const status = evaluateSugarStatus(Number(r.value), ranges);
      const color = STATUS_COLORS[status] || STATUS_COLORS.neutral;
      return `<circle cx="${cx}" cy="${cy}" r="6.5" fill="${color}" stroke="#ffffff" stroke-width="2"><title>${r.dateKey}: ${r.value} mg/dL</title></circle>`;
    })
    .join("");

  const firstLabel = sorted[0].dateKey.slice(5);
  const lastLabel = sorted[sorted.length - 1].dateKey.slice(5);

  return `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="auto" role="img" aria-label="Sugar readings line chart">
      ${rangeBand}
      ${gridLines}
      <polyline class="chart-line-anim" fill="none" stroke="#0f766e" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" points="${pointsAttr}"/>
      ${circles}
      <text x="${padLeft}" y="${height - 10}" text-anchor="start" font-size="14" font-weight="700" fill="#334155">${firstLabel}</text>
      ${sorted.length > 1 ? `<text x="${width - padRight}" y="${height - 10}" text-anchor="end" font-size="14" font-weight="700" fill="#334155">${lastLabel}</text>` : ""}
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
  // Angle from 180deg (left) to 0deg (right)
  const angle = Math.PI * (1 - pct);
  const cx = 130;
  const cy = 122;
  const r = 92;
  const dotX = (cx + r * Math.cos(angle)).toFixed(1);
  const dotY = (cy - r * Math.sin(angle)).toFixed(1);

  return `
    <svg viewBox="0 0 260 148" width="240" height="136" role="img" aria-label="${labelText}: ${Math.round(avgValue)} mg/dL">
      <path d="M 38 122 A 92 92 0 0 1 112 32" fill="none" stroke="#0ea5e9" stroke-width="16" stroke-linecap="round" opacity="0.88" />
      <path d="M 120 30 A 92 92 0 0 1 190 52" fill="none" stroke="#f59e0b" stroke-width="16" stroke-linecap="round" opacity="0.88" />
      <path d="M 198 60 A 92 92 0 0 1 222 122" fill="none" stroke="#ef4444" stroke-width="16" stroke-linecap="round" opacity="0.88" />
      <circle cx="${dotX}" cy="${dotY}" r="10" fill="#ffffff" stroke="#0f172a" stroke-width="4" />
      <text x="${cx}" y="102" text-anchor="middle" font-size="34" font-weight="800" fill="currentColor">${Math.round(avgValue)}</text>
      <text x="${cx}" y="122" text-anchor="middle" font-size="14" font-weight="600" fill="#64748b">mg/dL · ${labelText}</text>
    </svg>
  `;
}
