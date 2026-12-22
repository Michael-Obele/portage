// Round 6 (fork): push the 3D family. Top plate overlaps the bottom; deeper crate rim.
import { mkdirSync, writeFileSync } from "node:fs";

const OUT = new URL(".", import.meta.url).pathname;
mkdirSync(`${OUT}/concepts`, { recursive: true });

const INK = "#17161A";
const GREEN = "#2E9E5B";
const CREAM = "#F5F3EF";

// Iso cube: half-width w, top vertex at (cx, cy), body height h.
function cube(cx, cy, w, h, c) {
  const dy = w * 0.552;
  const top = `M${cx} ${cy}L${cx + w} ${cy + dy}L${cx} ${cy + dy * 2}L${cx - w} ${cy + dy}z`;
  const left = `M${cx - w} ${cy + dy}v${h}L${cx} ${cy + dy * 2 + h}v-${h}z`;
  const right = `M${cx + w} ${cy + dy}v${h}L${cx} ${cy + dy * 2 + h}v-${h}z`;
  return `<path d="${top}" fill="${c.top}"/><path d="${left}" fill="${c.left}"/><path d="${right}" fill="${c.right}"/>`;
}

const R6 = [
  { n: 1, name: "plates-overlap", fam: "3d stack", draw: (p) =>
    cube(16, 7.5, 10, 2.2, { top: p.fg + "66", left: p.fg + "40", right: p.fg + "33" }) +
    cube(16, 2.5, 10, 2.2, { top: p.accent, left: p.accent + "BF", right: p.accent + "99" }) },

  { n: 2, name: "plates-overlap-3", fam: "3d stack", draw: (p) =>
    cube(16, 12, 10, 2.2, { top: p.fg + "40", left: p.fg + "2B", right: p.fg + "22" }) +
    cube(16, 7.5, 10, 2.2, { top: p.fg + "73", left: p.fg + "4D", right: p.fg + "3D" }) +
    cube(16, 3, 10, 2.2, { top: p.accent, left: p.accent + "BF", right: p.accent + "99" }) },

  { n: 3, name: "plates-overlap-offset", fam: "3d stack", draw: (p) =>
    cube(14, 8, 10, 2.2, { top: p.fg + "66", left: p.fg + "40", right: p.fg + "33" }) +
    cube(17.5, 3, 10, 2.2, { top: p.accent, left: p.accent + "BF", right: p.accent + "99" }) },

  { n: 4, name: "crate-open-deep", fam: "3d crate", draw: (p) => `
    <path d="M16 6.6l6.6 3.65L16 13.9l-6.6-3.65z" fill="${p.fg}" fill-opacity="0.45"/>
    ${cube(16, 3.5, 10.5, 12.4, { top: "none", left: p.fg, right: p.fg + "8C" })}
    <path d="M16 3.5l10.5 5.8L16 15L5.5 9.3z M16 6.6l6.6 3.65L16 13.9l-6.6-3.65z" fill="${p.accent}" fill-rule="evenodd"/>
    <path d="M9.4 10.25L16 13.9v0" stroke="${p.accent}" stroke-width="0"/>` },

  { n: 5, name: "crate-lid-float", fam: "3d crate", draw: (p) =>
    cube(16, 1.5, 10, 1.6, { top: p.accent, left: p.accent + "BF", right: p.accent + "99" }) +
    cube(16, 8, 10.5, 11, { top: p.fg + "33", left: p.fg, right: p.fg + "8C" }) },

  { n: 6, name: "box-inset", fam: "3d crate", draw: (p) => `
    ${cube(16, 5, 10.5, 12, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M16 7.6l7.3 4L16 15.7l-7.3-4z" fill="${p.fg}" fill-opacity="0.45"/>
    <path d="M9 11.6v4.8L16 20v-4.8z" fill="${p.fg}" fill-opacity="0.3"/>
    <path d="M23 11.6v4.8L16 20v-4.8z" fill="${p.fg}" fill-opacity="0.2"/>` },

  { n: 7, name: "box-inner-line", fam: "3d crate", draw: (p) => `
    ${cube(16, 4.5, 10.5, 12, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M16 7.2l7 3.9L16 15l-7-3.9z" fill="none" stroke="${p.fg}" stroke-opacity="0.4" stroke-width="1.2"/>` },

  { n: 8, name: "box-tall-band", fam: "3d drive", draw: (p) => `
    ${cube(16, 4.5, 10.5, 13.5, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M5.5 14.3L16 20.1v2.6L5.5 16.9z" fill="${p.accent}" fill-opacity="0.9"/>
    <path d="M26.5 14.3L16 20.1v2.6l10.5-5.7z" fill="${p.accent}" fill-opacity="0.7"/>` },

  { n: 9, name: "box-front-check", fam: "3d drive", draw: (p, id) => `
    <clipPath id="${id}">
      <path d="M5.5 9.3v12.4L16 27.5V15z"/>
      <path d="M26.5 9.3v12.4L16 27.5V15z"/>
    </clipPath>
    ${cube(16, 3.5, 10.5, 12.4, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M10 19l4.8 4.8 9-10.5" stroke="${p.accent}" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round" clip-path="url(#${id})"/>` },

  { n: 10, name: "box-stack-2", fam: "3d stack", draw: (p) =>
    cube(16, 10, 10.5, 10, { top: p.fg + "73", left: p.fg, right: p.fg + "8C" }) +
    cube(16, 3.5, 7.5, 7, { top: p.accent, left: p.accent + "BF", right: p.accent + "99" }) },

  { n: 11, name: "crate-notch", fam: "3d crate", draw: (p) => `
    ${cube(16, 4.5, 10.5, 12, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M16 15l10.5-5.8v2.6L16 17.6 5.5 11.8V9.2z" fill="${p.accent}" fill-opacity="0.85"/>` },

  // the band, kept from round 5
  { n: 12, name: "box-band-mid", fam: "3d band", draw: (p) => `
    ${cube(16, 3.5, 10.5, 12.4, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M5.5 14.6L16 20.35v3.2L5.5 17.8z" fill="${p.accent}"/>
    <path d="M26.5 14.6L16 20.35v3.2l10.5-5.75z" fill="${p.accent}" fill-opacity="0.78"/>` },

  { n: 13, name: "box-band-thin", fam: "3d band", draw: (p) => `
    ${cube(16, 3.5, 10.5, 12.4, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M5.5 12.6L16 18.35v2L5.5 14.6z" fill="${p.accent}"/>
    <path d="M26.5 12.6L16 18.35v2l10.5-5.75z" fill="${p.accent}" fill-opacity="0.78"/>` },

  { n: 14, name: "box-band-drive", fam: "3d band", draw: (p) => `
    ${cube(16, 8.5, 11.5, 8, { top: p.accent, left: p.fg, right: p.fg + "8C" })}
    <path d="M4.5 18.9L16 25.2v2.5L4.5 21.4z" fill="${p.accent}"/>
    <path d="M27.5 18.9L16 25.2v2.5l11.5-6.3z" fill="${p.accent}" fill-opacity="0.78"/>
    <ellipse cx="7.2" cy="16.2" rx="1.25" ry="0.9" fill="${p.accent}"/>` },

  { n: 15, name: "plates-rim", fam: "3d stack", draw: (p) => `
    ${cube(16, 10, 10, 2.2, { top: p.fg + "66", left: p.fg + "40", right: p.fg + "33" })}
    <path d="M16 2.5l8.5 4.7L16 11.9 7.5 7.2z M16 4.8l5.4 3L16 10.4l-5.4-3z" fill="${p.accent}" fill-rule="evenodd"/>
    <path d="M7.5 7.2v2.5L16 14.4v-2.5z" fill="${p.accent}" fill-opacity="0.8"/>
    <path d="M24.5 7.2v2.5L16 14.4v-2.5z" fill="${p.accent}" fill-opacity="0.6"/>` },
];

function icon(c, size, mode, onDark = false) {
  const fg = onDark ? CREAM : INK;
  const accent = mode === "mono" ? fg : GREEN;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}">${c.draw({ fg, accent }, `m${c.n}`)}</svg>`;
}

for (const c of R6) {
  writeFileSync(`${OUT}concepts/${String(c.n).padStart(2, "0")}-${c.name}-color.svg`, icon(c, 256, "color", true));
  writeFileSync(`${OUT}concepts/${String(c.n).padStart(2, "0")}-${c.name}-mono.svg`, icon(c, 256, "mono"));
}

const cards = R6.map((c) => `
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
  <h1>Portage logo concepts - round 6 (fork)</h1>
  <p class="sub">12 marks: the 3D family pushed. Top plate in front of the bottom, deeper crate rims. Colour on dark, mono on cream, cream tile at 32px and 16px. Nothing is attached to the app.</p>
  <div class="grid">${cards}</div>
</body></html>`;

writeFileSync(`${OUT}contact-sheet.html`, html);
console.log(`${OUT}contact-sheet.html`);
