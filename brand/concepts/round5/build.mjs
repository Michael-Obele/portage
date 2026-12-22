// Round 5 (fork): iso/3D directions and two-tone checks. Dark contact sheet. Exploration only.
import { mkdirSync, writeFileSync } from "node:fs";

const OUT = new URL(".", import.meta.url).pathname;
mkdirSync(`${OUT}/concepts`, { recursive: true });

const INK = "#17161A";
const GREEN = "#2E9E5B";
const CREAM = "#F5F3EF";

// Iso cube faces on the 32 grid.
const TOP = "M16 3.5l10.5 5.8L16 15L5.5 9.3z";
const LEFT = "M5.5 9.3v12.4L16 27.5V15z";
const RIGHT = "M26.5 9.3v12.4L16 27.5V15z";

// draw(p, id) -> svg body. Masks: white = keep, black = cut.
const R5 = [
  // A. isometric, two-tone
  { n: 1, name: "iso-box", fam: "3d", draw: (p) => `
    <path d="${TOP}" fill="${p.accent}"/>
    <path d="${LEFT}" fill="${p.fg}"/>
    <path d="${RIGHT}" fill="${p.fg}" fill-opacity="0.55"/>` },

  { n: 2, name: "iso-box-inverse", fam: "3d", draw: (p) => `
    <path d="${TOP}" fill="${p.fg}"/>
    <path d="${LEFT}" fill="${p.accent}"/>
    <path d="${RIGHT}" fill="${p.fg}" fill-opacity="0.55"/>` },

  { n: 3, name: "iso-box-band", fam: "3d", draw: (p) => `
    <path d="${TOP}" fill="${p.accent}"/>
    <path d="${LEFT}" fill="${p.fg}"/>
    <path d="${RIGHT}" fill="${p.fg}" fill-opacity="0.55"/>
    <path d="M5.5 14.3L16 20v3L5.5 17.3z" fill="${p.accent}"/>
    <path d="M26.5 14.3L16 20v3l10.5-5.7z" fill="${p.accent}" fill-opacity="0.8"/>` },

  { n: 4, name: "iso-plates", fam: "3d", draw: (p) => `
    <path d="M16 5L26 10.3L16 15.6L6 10.3z" fill="${p.fg}" fill-opacity="0.4"/>
    <path d="M6 10.3v2.4L16 18v-2.4z" fill="${p.fg}" fill-opacity="0.28"/>
    <path d="M26 10.3v2.4L16 18v-2.4z" fill="${p.fg}" fill-opacity="0.22"/>
    <path d="M16 12.5L26 17.8L16 23.1L6 17.8z" fill="${p.accent}"/>
    <path d="M6 17.8v2.4L16 25.5v-2.4z" fill="${p.accent}" fill-opacity="0.75"/>
    <path d="M26 17.8v2.4L16 25.5v-2.4z" fill="${p.accent}" fill-opacity="0.55"/>` },

  { n: 5, name: "iso-open-crate", fam: "3d", draw: (p) => `
    <path d="M16 3.5l10.5 5.8L16 15L5.5 9.3z M16 6.4l6.9 3.8L16 14l-6.9-3.8z" fill="${p.accent}" fill-rule="evenodd"/>
    <path d="${LEFT}" fill="${p.fg}"/>
    <path d="${RIGHT}" fill="${p.fg}" fill-opacity="0.55"/>` },

  { n: 6, name: "iso-box-front-check", fam: "3d", draw: (p) => `
    <path d="${TOP}" fill="${p.accent}"/>
    <path d="${LEFT}" fill="${p.fg}"/>
    <path d="${RIGHT}" fill="${p.fg}" fill-opacity="0.55"/>
    <path d="M9.5 18.5l4.8 4.8 8.7-10" stroke="${p.accent}" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` },

  { n: 7, name: "iso-drive", fam: "3d", draw: (p) => `
    <path d="M16 7.5L26 12.8L16 18.1L6 12.8z" fill="${p.accent}"/>
    <path d="M6 12.8v5.6L16 23.7v-5.6z" fill="${p.fg}"/>
    <path d="M26 12.8v5.6L16 23.7v-5.6z" fill="${p.fg}" fill-opacity="0.55"/>
    <ellipse cx="8.8" cy="16.4" rx="1.2" ry="0.9" fill="${p.accent}"/>` },

  // B. two-tone checks, flat
  { n: 8, name: "modular-inverse", fam: "two-tone", draw: (p) => `
    <path d="M4.5 17.5l7 7" stroke="${p.accent}" stroke-width="5" stroke-linecap="round"/>
    <path d="M11.5 24.5L27.5 5.5" stroke="${p.fg}" stroke-width="5" stroke-linecap="round"/>` },

  { n: 9, name: "modular-fat", fam: "two-tone", draw: (p) => `
    <path d="M4.5 19l6 6" stroke="${p.fg}" stroke-width="5.6" stroke-linecap="round"/>
    <path d="M10.5 25L27 6" stroke="${p.accent}" stroke-width="5.6" stroke-linecap="round"/>` },

  { n: 10, name: "modular-gap", fam: "two-tone", draw: (p) => `
    <path d="M4.5 17.5l6 6" stroke="${p.fg}" stroke-width="4.8" stroke-linecap="round"/>
    <path d="M13 22.5L27.5 6" stroke="${p.accent}" stroke-width="4.8" stroke-linecap="round"/>` },

  { n: 11, name: "drive-check-green", fam: "two-tone", draw: (p) => `
    <rect x="2.5" y="7" width="27" height="18" rx="5.5" fill="${p.fg}"/>
    <circle cx="7.5" cy="12" r="1.6" fill="${p.accent}"/>
    <path d="M9.5 17l4 4 8.5-9.5" stroke="${p.accent}" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` },

  { n: 12, name: "crate-check-green", fam: "two-tone", draw: (p) => `
    <path d="M4 12v16.5h24V12" fill="none" stroke="${p.fg}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="M10 20l4.5 4.5 8-9.5" stroke="${p.accent}" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` },

  { n: 13, name: "tile-drive-green", fam: "two-tone", draw: (p, id) => `
    <mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">
      <rect x="3" y="3" width="26" height="26" rx="7.5" fill="#fff"/>
      <rect x="8" y="11" width="16" height="10" rx="3" fill="#000"/>
    </mask>
    <rect x="3" y="3" width="26" height="26" rx="7.5" fill="${p.fg}" mask="url(#${id})"/>
    <path d="M11.5 16l3 3 6-7" stroke="${p.accent}" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` },

  { n: 14, name: "bar-check-inverse", fam: "two-tone", draw: (p) => `
    <rect x="2.5" y="14" width="11" height="4" rx="2" fill="${p.accent}"/>
    <path d="M11.5 16l6 6 12-13.5" stroke="${p.fg}" stroke-width="4.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` },

  { n: 15, name: "tile-check-inverse", fam: "two-tone", draw: (p, id) => `
    <mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">
      <rect x="3" y="3" width="26" height="26" rx="7.5" fill="#fff"/>
      <path d="M9 16.5l4.5 4.5 9-10.5" stroke="#000" stroke-width="3.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </mask>
    <rect x="3" y="3" width="26" height="26" rx="7.5" fill="${p.accent}" mask="url(#${id})"/>` },
];

function icon(c, size, mode, onDark = false) {
  const fg = onDark ? CREAM : INK;
  const accent = mode === "mono" ? fg : GREEN;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}">${c.draw({ fg, accent }, `m${c.n}`)}</svg>`;
}

for (const c of R5) {
  writeFileSync(`${OUT}concepts/${String(c.n).padStart(2, "0")}-${c.name}-color.svg`, icon(c, 256, "color", true));
  writeFileSync(`${OUT}concepts/${String(c.n).padStart(2, "0")}-${c.name}-mono.svg`, icon(c, 256, "mono"));
}

const cards = R5.map((c) => `
  <div class="card">
    <div class="hd"><span class="num">${String(c.n).padStart(2, "0")}</span><span class="nm">${c.name}</span><span class="fam">${c.fam}</span></div>
    <div class="row">
      <div class="big dark">${icon(c, 84, "color", true)}</div>
      <div class="big light">${icon(c, 84, "mono")}</div>
      <div class="tiles">
        <div class="tile t32">${icon(c, 32, "color")}</div>
        <div class="tile t16">${icon(c, 16, "color")}</div>
      </div>
    </div>
  </div>`).join("\n");

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; background: #141317; color: ${CREAM};
         font: 13px/1.35 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  h1 { font-size: 18px; margin: 0 0 4px; letter-spacing: -0.01em; }
  .sub { color: #8f8b84; margin: 0 0 22px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
  .card { background: #1D1C21; border: 1px solid #2E2C33; border-radius: 12px; padding: 12px; }
  .hd { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
  .num { font-variant-numeric: tabular-nums; font-weight: 700; color: #6f6a62; }
  .nm { font-weight: 600; }
  .fam { margin-left: auto; color: #7c776e; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }
  .row { display: flex; align-items: center; gap: 8px; }
  .big { display: flex; align-items: center; justify-content: center; border-radius: 8px; }
  .big.dark { background: #0E0D11; width: 96px; height: 96px; border: 1px solid #26242b; }
  .big.light { background: ${CREAM}; width: 96px; height: 96px; }
  .tiles { display: flex; align-items: center; gap: 8px; margin-left: auto; }
  .tile { display: flex; align-items: center; justify-content: center; background: ${CREAM}; border-radius: 22%; }
  .t32 { width: 40px; height: 40px; }
  .t16 { width: 22px; height: 22px; border-radius: 24%; }
</style></head>
<body>
  <h1>Portage logo concepts - round 5 (fork)</h1>
  <p class="sub">15 marks: iso/3D two-tone shapes and two-tone checks. Colour on dark, mono on cream, then cream tile at 32px and 16px. Nothing is attached to the app.</p>
  <div class="grid">${cards}</div>
</body></html>`;

writeFileSync(`${OUT}contact-sheet.html`, html);
console.log(`${OUT}contact-sheet.html`);
