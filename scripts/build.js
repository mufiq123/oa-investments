// scripts/build.js
// Generates dist/index.html — the one-page O.A. Investments dashboard — from
// data/history.json (value over time), data/latest.json (holdings) and
// data/deposits.json (the one hand-maintained figure; see the stats block).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const history = JSON.parse(readFileSync(join(root, 'data', 'history.json'), 'utf8'));
const latestPath = join(root, 'data', 'latest.json');
const latest = existsSync(latestPath) ? JSON.parse(readFileSync(latestPath, 'utf8')) : null;

const total = latest ? latest.total : history[history.length - 1].value;
const positions = latest ? latest.positions : [];
const asOf = latest ? latest.date : history[history.length - 1].date;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const money = (n) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const short$ = (n) => (n >= 1000 ? '$' + Math.round(n / 1000) + 'k' : '$' + Math.round(n));
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const prettyDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};

// The snapshot line: when the last run got fresh data from Plaid, in Chicago
// time (the build runs in UTC on GitHub) — the same format as the net-worth
// site. Data from before updated_at existed has only a date.
const snapshotWhen = latest?.updated_at
  ? new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(latest.updated_at))
  : prettyDate(asOf);

const monthYear = (iso) => {
  const [y, m] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
const tickLabel = (iso) => {
  const [y, m] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ’${String(y).slice(2)}`;
};

// ---- charts (SVG, time-scaled x axis) ----
// Used for both the account value and the gains history. `fmt` writes a
// point's label, `axisFmt` a gridline's; gridVals runs from the bottom of the
// plot to the top and must include 0, which the fill is drawn from.
// Colors are CSS custom properties, so the chart follows the active theme.
function chartSVG(points, { name, label, fmt, axisFmt, gridVals, endDx = -12, signed = false }) {
  const W = 680, H = 400, PL = 56, PR = 20, PT = 30, PB = 42;
  // The viewBox starts above y=0 purely to give the scrubber's value label
  // somewhere to sit when the point being read is at the top of the plot.
  const VT = -34;
  const t = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  const t0 = t(points[0].date);
  const t1 = t(points[points.length - 1].date);
  const yMin = gridVals[0], yMax = gridVals[gridVals.length - 1];
  const X = (tt) => PL + ((tt - t0) / Math.max(t1 - t0, 1)) * (W - PL - PR);
  const Y = (v) => PT + (1 - (v - yMin) / (yMax - yMin)) * (H - PT - PB);

  const line = points.map((p) => `${X(t(p.date)).toFixed(1)},${Y(p.value).toFixed(1)}`).join(' ');
  const area = `${PL},${Y(0).toFixed(1)} ${line} ${X(t1).toFixed(1)},${Y(0).toFixed(1)}`;

  const grid = gridVals.map((v) => `
      <line x1="${PL}" y1="${Y(v).toFixed(1)}" x2="${W - PR}" y2="${Y(v).toFixed(1)}" stroke="var(${v === 0 && yMin < 0 ? '--ink-muted' : '--rule-strong'})" stroke-dasharray="5 5"/>
      <text class="money" x="${PL - 10}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" font-size="13" fill="var(--ink-muted)">${axisFmt(v)}</text>`).join('');

  const n = points.length;
    // Ticks sit at fractions of the full date range, so labels stay evenly spaced
  // no matter how unevenly the history points themselves are distributed.
  const xticks = [0, 0.25, 0.5, 0.75, 1].map((f, fi) => {
    const tt = t0 + f * (t1 - t0);
    const d = new Date(tt);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    // The first and last ticks sit on the plot edges, so a centred label there
    // would overflow the viewBox and get clipped. Anchor those two inward.
    const anchor = fi === 0 ? 'start' : fi === 4 ? 'end' : 'middle';
    return `
      <text x="${X(tt).toFixed(1)}" y="${H - 12}" text-anchor="${anchor}" font-size="13" fill="var(--ink-muted)">${tickLabel(iso)}</text>`;
  }).join('');

  // The fill fades from 25% at the top to 2% at the bottom. A signed chart is
  // green above zero and red below it, switching exactly on the zero line; the
  // red deepens again towards the lowest point, so a loss is easy to see.
  const stop = (at, color, opacity) =>
    `<stop offset="${(at * 100).toFixed(2)}%" stop-color="var(${color})" stop-opacity="${opacity.toFixed(3)}"/>`;
  const hi = Math.max(0, ...points.map((p) => p.value)), lo = Math.min(0, ...points.map((p) => p.value));
  const zero = hi / (hi - lo || 1); // how far down the fill the zero line is
  const atZero = 0.25 - 0.23 * zero;
  const stops = (signed
    ? [stop(0, '--gain', 0.25), stop(zero, '--gain', atZero), ...(lo < 0 ? [stop(zero, '--loss', atZero), stop(1, '--loss', 0.25)] : [])]
    : [stop(0, '--gold', 0.25), stop(1, '--gold', 0.02)]).join('');

  const last = points[n - 1];
  const lx = X(t(last.date)), ly = Y(last.value);

  // Everything the scrubber needs, carried on the element so the page stays a
  // single self-contained file. Only real history points are listed: the
  // scrubber snaps to these rather than interpolating, because a value read
  // off the line between two monthly points is one the portfolio never held.
  const scrubData = points.map((p) => ({
    x: +X(t(p.date)).toFixed(1),
    y: +Y(p.value).toFixed(1),
    v: fmt(p.value),
    m: tickLabel(p.date),
  }));

  return `
  <svg class="chart" viewBox="0 ${VT} ${W} ${H - VT}" style="width:100%;height:auto;display:block" role="img" aria-label="${label}"
       data-points='${JSON.stringify(scrubData)}' data-w="${W}" data-pl="${PL}" data-pr="${PR}" data-top="${VT + 14}">
    <defs>
      <linearGradient id="fill-${name}" x1="0" y1="0" x2="0" y2="1">
        ${stops}
      </linearGradient>
    </defs>
    ${grid}
    <polygon points="${area}" fill="url(#fill-${name})"/>
    <polyline points="${line}" fill="none" stroke="var(--gold)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle class="endDot" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="7" fill="var(--surface)" stroke="var(--gold)" stroke-width="3.5"/>
    <text class="endLabel money" x="${(lx + endDx).toFixed(1)}" y="${(ly - 14).toFixed(1)}" text-anchor="end" font-size="16" font-weight="700" fill="var(--ink-soft)">${fmt(last.value)}</text>
    <g class="xticks">${xticks}
    </g>
    <g class="scrub" opacity="0" pointer-events="none">
      <line class="scrubLine" y1="${PT}" y2="${H - PB}" stroke="var(--ink-muted)" stroke-width="1" stroke-dasharray="4 4"/>
      <circle class="scrubDot" r="7" fill="var(--surface)" stroke="var(--gold)" stroke-width="3.5"/>
      <text class="scrubVal money" text-anchor="middle" font-size="16" font-weight="700" fill="var(--ink)"></text>
      <text class="scrubMonth" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ink)" y="${H - 12}"></text>
    </g>
    <rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/>
  </svg>`;
}

// ---- performance stats ----
// history.json records portfolio VALUE, not cash flow, so net deposits cannot be
// derived from it: a rise could be a deposit or a market gain. Net deposits is
// therefore read from data/deposits.json (maintained by hand), and the gain
// figures are derived from it plus the current total, so they stay in step with
// the daily refresh. If the file is missing or unusable, the whole stats row is
// omitted rather than shown with wrong numbers.
const depositsPath = join(root, 'data', 'deposits.json');
let depositsFile = null;
try {
  if (existsSync(depositsPath)) depositsFile = JSON.parse(readFileSync(depositsPath, 'utf8'));
} catch (err) {
  console.warn(`Could not read data/deposits.json (${err.message}) — hiding the stats row.`);
}
// base covers the history Plaid cannot reach; the ledger is everything the
// daily run has recorded since. The older single-number shape still works.
const netDeposits = (() => {
  if (!depositsFile) return null;
  if (Number.isFinite(depositsFile.base)) {
    const ledger = Array.isArray(depositsFile.ledger) ? depositsFile.ledger : [];
    const sum = ledger.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
    const total = round2(depositsFile.base + sum);
    return total > 0 ? total : null;
  }
  return Number.isFinite(depositsFile.net_deposits) && depositsFile.net_deposits > 0
    ? depositsFile.net_deposits
    : null;
})();

let statsHTML = '';
if (netDeposits != null) {
  const gains = round2(total - netDeposits);
  const gainPct = (gains / netDeposits) * 100;
  const up = gains >= 0;
  const sign = up ? '+' : '−'; // a real minus sign, not a hyphen
  const cls = up ? 'up' : 'down';
  const span = `${monthYear(history[0].date)} – ${monthYear(history[history.length - 1].date)}`;
  const src = depositsFile.note ? ` ${depositsFile.note}` : '';
  statsHTML = `
    <div class="stats">
      <div><div class="label">Net invested</div><div class="v money">${money(netDeposits)}</div></div>
      <div><div class="label">Total gains</div><div class="v ${cls} money">${sign}${money(Math.abs(gains))}</div></div>
      <div><div class="label">Return</div><div class="v ${cls} money">${sign}${Math.abs(gainPct).toFixed(1)}%</div></div>
    </div>`;
}

// ---- gains history ----
// Gain at each history point as a percent of the money invested by that date:
// the same figure as Return above, over time. Net invested on a past date is
// the sum of the dated deposits up to it, from base_entries and the ledger, so
// each new month needs nothing but the deposits the daily run already records.
const pctText = (n, digits = 1) => {
  const r = Number(n.toFixed(digits)) || 0; // no "−0.0%"
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(digits)}%`;
};
const gainsHistory = (() => {
  if (netDeposits == null || !Number.isFinite(depositsFile.base)) return [];
  const list = (v) => (Array.isArray(v) ? v : []);
  const sum = (entries) => round2(entries.reduce((acc, e) => acc + (Number(e.amount) || 0), 0));
  const baseEntries = list(depositsFile.base_entries);
  // Without a breakdown that adds up to base, dates inside base are unknown.
  const baseDated = sum(baseEntries) === round2(depositsFile.base);
  if (!baseDated) console.warn('base_entries do not add up to base — gains chart starts after base_through.');
  const entries = [...baseEntries, ...list(depositsFile.ledger)];
  return history.flatMap((p, i) => {
    let invested;
    if (i === history.length - 1) invested = netDeposits; // always agrees with Return
    else if (baseDated) invested = sum(entries.filter((e) => e.date <= p.date));
    else if (p.date >= depositsFile.base_through)
      invested = round2(depositsFile.base + sum(list(depositsFile.ledger).filter((e) => e.date <= p.date)));
    return invested > 0 ? [{ date: p.date, value: (p.value / invested - 1) * 100 }] : [];
  });
})();

// Round gridlines that always include 0, since gains can be negative.
function percentGrid(values) {
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => (hi - lo) / s <= 4) ?? 1000;
  const first = Math.floor(lo / step), last = Math.max(Math.ceil(hi / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

const valueTop = Math.max(...history.map((p) => p.value)) * 1.06;
const valueChart = chartSVG(history, {
  name: 'value', label: 'Account value over time', fmt: money, axisFmt: short$,
  gridVals: [0, valueTop / 2, valueTop],
});
// One point is not a line, so the switch only appears from two.
const gainsChart = gainsHistory.length < 2 ? '' : chartSVG(gainsHistory, {
  name: 'gains', label: 'Gains over time, as a percent of money invested',
  fmt: (v) => pctText(v), axisFmt: (v) => pctText(v, 0),
  signed: true,
  endDx: 16, // short label: sits over the last point, clear of a falling line
  gridVals: percentGrid(gainsHistory.map((p) => p.value)),
});

// ---- holdings ----
const GOLD_SHADES = ['var(--gold-1)','var(--gold-2)','var(--gold-3)','var(--gold-4)','var(--gold-5)','var(--gold-6)'];
let allocBar = '';
let rows = '';

// Rows sorted by gain, best first, like the net-worth site. Rows with no

// gain (cash, or a cost Plaid did not report) go last, largest first. The

// allocation bar keeps its largest-first order.

const byGain = [...positions]

  .map((p) => ({ ...p, gain: p.cost_basis > 0 ? (p.value / p.cost_basis - 1) * 100 : null }))

  .sort((a, b) => (a.gain == null) - (b.gain == null) || (b.gain ?? 0) - (a.gain ?? 0) || b.value - a.value);

if (positions.length) {
  allocBar = `<div style="display:flex;height:8px;border-radius:99px;overflow:hidden;margin-top:14px">` +
    positions.map((p, i) => `<div style="width:${(p.value / total * 100).toFixed(2)}%;background:${GOLD_SHADES[i % GOLD_SHADES.length]}"></div>`).join('') +
    `</div>`;
  rows = byGain.map((p) => {
    const pct = (p.value / total) * 100;
    // Plaid reports full legal names ("Vanguard World Fund - Vanguard
    // Information Technology ETF"). The issuing-entity prefix is noise and, in
    // a nowrap column this narrow, pushes the part that identifies the fund
    // past the ellipsis. Show whatever follows the first " - " instead, and
    // fall back to the whole name when there is no prefix to strip. Matching
    // on spaced " - " leaves hyphenated words like "Exchange-Traded" alone.
    const cut = p.name.indexOf(' - ');
    const name = (cut === -1 ? '' : p.name.slice(cut + 3).trim()) || p.name;
    // What the shares now held cost on average. Left out when Plaid has no cost
    // (cash), like the gain below.
    const avgLine = p.cost_basis > 0 && p.quantity > 0
      ? `<div class="money avg">Average Purchase Price: ${money(p.cost_basis / p.quantity)}</div>`
      : '';
    const sharesLine = p.quantity != null ? `${Number(p.quantity).toFixed(2)} shares` : 'ETF';
    // All-time gain on the shares held, against Plaid's cost basis. Blank
    // when there is no basis (cash) rather than a made-up figure.
    const gain = p.cost_basis > 0 ? (p.value / p.cost_basis - 1) * 100 : null;
    const gainLine = gain == null ? ''
      : `<span style="color:var(${gain >= 0 ? '--gain' : '--loss'})">${gain >= 0 ? '+' : '−'}${Math.abs(gain).toFixed(1)}%</span>`;
    return `
    <div style="display:flex;align-items:center;gap:12px;padding:14px 0;border-top:1px solid var(--rule)">
      <div style="width:46px;height:46px;border-radius:12px;background:var(--chip-bg);color:var(--chip-ink);font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;flex:none">${p.ticker.slice(0, 5)}</div>
      <div style="flex:1;min-width:0">
        <div style="font-weight:700;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${name}</div>
        ${avgLine}
        <div class="money" style="color:var(--ink-muted);font-size:12.5px;margin-top:2px">${sharesLine}</div>
      </div>
      <div style="display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;align-self:stretch;flex:none">
        <div class="money" style="font-weight:800;font-size:15.5px">${money(p.value)}</div>
        <div class="money" style="font-size:12.5px;font-weight:700;margin-top:2px">${gainLine}</div>
        <div class="money" style="color:var(--ink-muted);font-size:12.5px">${pct.toFixed(1)}%</div>
      </div>
    </div>`;
  }).join('');
} else {
  rows = `<div style="padding:18px 0;color:var(--ink-muted)">Holdings appear after the first data refresh.</div>`;
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f6f4ee" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#161412" media="(prefers-color-scheme: dark)"><link rel="apple-touch-icon" href="apple-touch-icon.png"><link rel="icon" type="image/png" href="icon-192.png"><link rel="manifest" href="site.webmanifest"><meta name="theme-color" content="#b98a2f">
<title>O.A. Investments</title>
<style>
  /* Light theme (default). Every color is a token, so the dark override below
     also reaches colors used inside inline style attributes and the SVG —
     inline styles outrank a media query, but var() lookups still resolve. */
  :root {
    --bg: #f6f4ee;
    --surface: #ffffff;
    --ink: #1c1917;
    --ink-soft: #44403c;
    --ink-muted: #a8a29e;
    --rule: #f0ece1;
    --rule-strong: #e7e2d6;
    --gold: #a97e2f;
    --loss: #a8412a;
    --gain: #1f8a4c;
    --chip-bg: #f5ead3;
    --chip-ink: #8a6a24;
    --warn-bg: #fdf4e3;
    --warn-ink: #7a5312;
    --warn-border: #f0dcb4;
    --hero-bg: #a97e2f;
    --hero-ink: #ffffff;
    --hero-label: rgba(255,255,255,.74);
    --shadow: 0 1px 2px rgba(28,25,23,.05);
    --gold-1: #a97e2f; --gold-2: #bd9440; --gold-3: #cfa856;
    --gold-4: #ddbd72; --gold-5: #e8d094; --gold-6: #f0e0b8;
  }
  /* Dark theme, following the OS / app appearance setting. */
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #161412;
      --surface: #211e1a;
      --ink: #f5f1e8;
      --ink-soft: #d6cfc2;
      --ink-muted: #9d968c;
      --rule: #2b2721;
      --rule-strong: #322d26;
      --gold: #d2a44a;
      --loss: #e2806a;
      --gain: #4cc37e;
      --chip-bg: #3a301d;
      --chip-ink: #e3c47e;
      --warn-bg: #2e2413;
      --warn-ink: #edcd8d;
      --warn-border: #4d3c1d;
      --hero-bg: #8a6c2b;
      --hero-ink: #ffffff;
      --hero-label: rgba(255,255,255,.76);
      --shadow: 0 1px 2px rgba(0,0,0,.4);
      --gold-1: #d2a44a; --gold-2: #c1913d; --gold-3: #ad7f33;
      --gold-4: #91692a; --gold-5: #765422; --gold-6: #5b401b;
    }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
  .wrap { max-width: 520px; margin: 0 auto; padding: 20px 16px 40px; }
  .topbar { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
  .topbar img { width: 44px; height: 44px; border-radius: 12px; object-fit: cover; }
  .topbar .name { font-weight: 800; font-size: 18px; }
  .topbar .sub { color: var(--ink-muted); font-size: 12.5px; margin-top: 1px; }
  .eye { margin-left: auto; width: 40px; height: 40px; border-radius: 99px; border: 1px solid var(--rule-strong); background: var(--surface); color: inherit; cursor: pointer; font-size: 18px; }
  .card { background: var(--surface); border-radius: 20px; padding: 22px 20px; margin-bottom: 14px; box-shadow: var(--shadow); }
  .label { color: var(--ink-muted); font-size: 13px; font-weight: 600; }
  .hero { font-size: 44px; font-weight: 800; letter-spacing: -1px; margin-top: 6px; }
  .hero-sub { color: var(--ink-muted); font-size: 13px; margin-top: 6px; }
  /* Filled gold banner. Redefining the gold ramp here rather than restyling the
     bar directly is what lets it work: the allocation segments carry their
     colour in an inline style as var(--gold-N), which a class rule could not
     override, but a custom property redefined on the ancestor resolves through. */
  .hero-card { background: var(--hero-bg); color: var(--hero-ink);
    --gold-1: rgba(255,255,255,.98); --gold-2: rgba(255,255,255,.80);
    --gold-3: rgba(255,255,255,.64); --gold-4: rgba(255,255,255,.50);
    --gold-5: rgba(255,255,255,.38); --gold-6: rgba(255,255,255,.28); }
  .hero-card .label, .hero-card .hero-sub { color: var(--hero-label); }
  /* Three figures spread edge to edge: left, centre, right. Columns size to
     their content rather than splitting the width evenly, so a long gains
     figure on a phone can't run into its neighbour. */
  .stats { display: flex; justify-content: space-between; gap: 12px; margin-top: 16px; border-top: 1px solid var(--rule); padding-top: 14px; }
  .stats > div { display: flex; flex-direction: column; min-width: 0; }
  .stats > div:nth-child(2) { align-items: center; text-align: center; } .stats > div:nth-child(3) { align-items: flex-end; text-align: right; }
  
  .stats .label { font-size: 12.5px; line-height: 1.35; white-space: nowrap; }
  .stats .v { font-weight: 800; font-size: clamp(14px, 4.2vw, 16px); margin-top: 5px; white-space: nowrap; }
  .stats .v.up { color: var(--gold); }
  .stats .v.down { color: var(--loss); }
  .sect { display: flex; align-items: baseline; justify-content: space-between; margin: 22px 4px 10px; }
  .sect h2 { font-size: 19px; font-weight: 800; }
  .flip { align-self: center; display: flex; align-items: center; justify-content: center; width: 38px; height: 38px; margin: -8px 0 -4px; border-radius: 99px; border: 1px solid var(--rule-strong); background: var(--surface); color: var(--gold); cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .sect span { color: var(--ink-muted); font-size: 12.5px; }
  /* On a phone this line is wider than its column; it runs on into the empty
     space left of the gain, and only wraps on the narrowest screens. */
  .avg { color: var(--ink-muted); font-size: 12.5px; margin-top: 2px; white-space: nowrap; }
  @media (max-width: 380px) { .avg { font-size: 11.5px; } }
  @media (max-width: 349px) { .avg { white-space: normal; } }
  .fine { color: var(--ink-muted); font-size: 11.5px; text-align: center; margin-top: 18px; line-height: 1.6; }
  /* blur scales with font size so a 12px share count is hidden as well as the 44px total */
  .chart { touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; cursor: crosshair; }
  /* outline in the card colour, so a label stays readable where it crosses the line */
  .chart .endLabel, .chart .scrubVal { paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; }
  .hide-values .money { filter: blur(0.4em); }
  /* WebKit does not reliably apply CSS filters to individual SVG elements,
     so on iOS the chart's labels stayed sharp while everything else blurred.
     Hide them outright instead — opacity works on SVG text everywhere. */
  .hide-values text.money { opacity: 0; }
  .stale { display: flex; gap: 9px; align-items: flex-start; background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-border); border-radius: 14px; padding: 12px 14px; margin-bottom: 14px; font-size: 12.5px; line-height: 1.5; }
  .stale[hidden] { display: none; }
  .stale b { font-weight: 800; }
</style>
</head>
<body data-asof="${asOf}">
<div class="wrap">
  <div class="topbar">
    <img src="assets/logo.jpg" alt="O.A. Investments logo">
    <div><div class="name">O.A. Investments</div><div class="sub">Business account</div></div>
    <button class="eye" id="eye" aria-label="Hide or show dollar amounts">\u{1F441}</button>
  </div>

  <div class="stale" id="stale" hidden><span aria-hidden="true">⚠️</span><span><b>This page may be out of date.</b> <span id="stale-msg"></span></span></div>

  <div class="card hero-card">
    <div class="label">Current portfolio value</div>
    <div class="hero money">${money(total)}</div>
    <div class="hero-sub">Portfolio snapshot · ${snapshotWhen}</div>
    ${allocBar}
  </div>

  <div class="sect"><h2 id="chart-title" aria-live="polite">Account Value</h2>${gainsChart && `
    <button class="flip" id="flip" type="button" aria-label="Show gains chart"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4"/></svg></button>`}</div>
  <div class="card">
    <div id="chart-value">${valueChart}</div>${gainsChart && `<div id="chart-gains" hidden>${gainsChart}</div>`}${statsHTML}
  </div>

  <div class="sect"><h2>Holdings</h2><span>${positions.length} positions</span></div>
  <div class="card" style="padding-top:6px">${rows}</div>

  <div class="fine">Updated ${prettyDate(asOf)}</div>
</div>
<script>
  document.getElementById('eye').addEventListener('click', () => document.body.classList.toggle('hide-values'));

  // Staleness is worked out in the browser, not at build time, so the warning
  // still appears if the daily workflow stops running and this page is never
  // rebuilt — the case a build-time banner would silently miss.
  (function () {
    var asOf = document.body.getAttribute('data-asof');
    if (!asOf) return;
    var p = asOf.split('-').map(Number);
    if (p.length !== 3 || p.some(isNaN)) return;
    var snap = new Date(p[0], p[1] - 1, p[2]);
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var days = Math.round((today - snap) / 86400000);
    if (!(days >= 2)) return; // 0 = today, 1 = before today's noon refresh
    document.getElementById('stale-msg').textContent =
      'The last successful update was ' + days + ' days ago, so these figures are not current. The daily refresh may have stopped.';
    document.getElementById('stale').hidden = false;
  })();

  // The two-arrow button swaps the account value chart and the gains chart.
  (function () {
    var flip = document.getElementById('flip');
    if (!flip) return;
    var value = document.getElementById('chart-value'), gains = document.getElementById('chart-gains');
    flip.addEventListener('click', function () {
      var toGains = gains.hidden;
      gains.hidden = !toGains;
      value.hidden = toGains;
      document.getElementById('chart-title').textContent = toGains ? 'Gains' : 'Account Value';
      flip.setAttribute('aria-label', toGains ? 'Show account value chart' : 'Show gains chart');
    });
  })();

  // Chart scrubber: press and drag across the graph to read the value at a
  // point in time. Readings snap to real history points. While scrubbing, the
  // fixed x-axis labels give way to a single label for the point being read.
  document.querySelectorAll('svg.chart').forEach(function (svg) {
    var pts;
    try { pts = JSON.parse(svg.getAttribute('data-points') || '[]'); } catch (e) { return; }
    if (!pts.length) return;

    var W = +svg.getAttribute('data-w');
    var PL = +svg.getAttribute('data-pl');
    var PR = +svg.getAttribute('data-pr');
    var TOP = +svg.getAttribute('data-top'); // highest the label may sit
    var el = function (cls) { return svg.querySelector('.' + cls); };
    var scrub = el('scrub'), sLine = el('scrubLine'), sDot = el('scrubDot');
    var sVal = el('scrubVal'), sMon = el('scrubMonth');
    var ticks = el('xticks'), endLabel = el('endLabel'), endDot = el('endDot');
    var active = false;

    function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

    function nearest(clientX) {
      var r = svg.getBoundingClientRect();
      if (!r.width) return pts[pts.length - 1];
      var sx = (clientX - r.left) * (W / r.width);
      var best = pts[0], bd = Infinity;
      for (var i = 0; i < pts.length; i++) {
        var d = Math.abs(pts[i].x - sx);
        if (d < bd) { bd = d; best = pts[i]; }
      }
      return best;
    }

    function show(clientX) {
      var p = nearest(clientX);
      sLine.setAttribute('x1', p.x); sLine.setAttribute('x2', p.x);
      sDot.setAttribute('cx', p.x); sDot.setAttribute('cy', p.y);
      // keep both labels inside the viewBox no matter which point is picked
      var tx = clamp(p.x, PL + 48, W - PR - 48);
      sVal.setAttribute('x', tx);
      // 56 viewBox units above the dot, which is roughly 26 screen pixels on a
      // phone once the chart is scaled down to fit. TOP is inside the padding
      // added above the plot, so a reading on the highest point lifts clear
      // rather than being pinned onto the marker.
      sVal.setAttribute('y', Math.max(p.y - 56, TOP));
      sVal.textContent = p.v;
      sMon.setAttribute('x', tx);
      sMon.textContent = p.m;
      scrub.setAttribute('opacity', '1');
      ticks.setAttribute('opacity', '0');
      endLabel.setAttribute('opacity', '0');
      endDot.setAttribute('opacity', '0');
    }

    function hide() {
      if (!active) return;
      active = false;
      scrub.setAttribute('opacity', '0');
      ticks.setAttribute('opacity', '1');
      endLabel.setAttribute('opacity', '1');
      endDot.setAttribute('opacity', '1');
    }

    svg.addEventListener('pointerdown', function (e) {
      active = true;
      if (svg.setPointerCapture) { try { svg.setPointerCapture(e.pointerId); } catch (err) {} }
      show(e.clientX);
    });
    svg.addEventListener('pointermove', function (e) { if (active) show(e.clientX); });
    // pointercancel fires when the browser takes the gesture over for a
    // vertical scroll, which is exactly when the scrubber should get out of
    // the way rather than fight the page.
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      svg.addEventListener(ev, hide);
    });
  });
</script>
</body>
</html>`;

mkdirSync(join(root, 'dist', 'assets'), { recursive: true });
writeFileSync(join(root, 'dist', 'index.html'), html);
copyFileSync(join(root, 'assets', 'logo.jpg'), join(root, 'dist', 'assets', 'logo.jpg')); copyFileSync(join(root, 'apple-touch-icon.png'), join(root, 'dist', 'apple-touch-icon.png')); copyFileSync(join(root, 'icon-192.png'), join(root, 'dist', 'icon-192.png')); copyFileSync(join(root, 'icon-512.png'), join(root, 'dist', 'icon-512.png')); copyFileSync(join(root, 'site.webmanifest'), join(root, 'dist', 'site.webmanifest')); 
console.log(
  `Wrote dist/index.html (${(html.length / 1024).toFixed(1)} KB), ${history.length} history points, ${gainsHistory.length} gains points, ` +
  `${positions.length} positions, net deposits ` +
  `${netDeposits == null ? 'unset (stats row hidden)' : money(netDeposits)}.`
);
