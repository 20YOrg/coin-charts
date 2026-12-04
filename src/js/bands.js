import { priceToY } from './utils.js';

// Price bands over time: a heatmap of stretches, each a price range that held
// an amount from one moment to another, coloured by the amount. A
// liquidation heatmap is the case it was built for. The host hands them in
// with chart.setPriceBands():
//
//   {
//     bands: [{ start, end, low, high, value }],  // ms; end null = still open
//     colors: ['#2e1065', ...],  // low to high; the default runs purple to yellow
//     max: 5e7,                  // value at the top colour; default: the 98th
//                                // percentile of what is on screen
//     thickness: 3,              // px; each band is drawn as a line this thick
//   }

export const DEFAULT_BAND_COLORS = ['#2e1065', '#6b21a8', '#be185d', '#f472b6', '#fdba74', '#fef3c7'];

// The colour for t in [0, 1] along `colors`, interpolated in RGB.
export function bandColor(t, colors = DEFAULT_BAND_COLORS) {
    const clamped = Math.min(1, Math.max(0, t));
    const at = clamped * (colors.length - 1);
    const i = Math.min(colors.length - 2, Math.floor(at));
    const f = at - i;
    const [a, b] = [hexRgb(colors[i]), hexRgb(colors[i + 1])];
    const mix = k => Math.round(a[k] + (b[k] - a[k]) * f);
    return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

// Where values sit on the colour ramp: square root, so a band a quarter the
// size of the largest is still half way up, as on other liquidation heatmaps
// where one whale would otherwise leave everything else black.
export function bandShade(value, max) {
    if (!(max > 0)) return 0;
    return Math.sqrt(Math.max(0, value) / max);
}

export function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Bands placed on screen. `toX(ms)` gives the x of a moment (fractional
// candle positions are fine), `toY(price)` the y. Pure, for testing.
export function layoutPriceBands(bands, toX, toY, now, chartWidth, chartHeight) {
    const out = [];
    for (const band of bands || []) {
        const x1 = toX(band.start);
        const x2 = band.end == null ? chartWidth : toX(band.end);
        if (!(x2 > 0) || x1 >= chartWidth || x2 <= x1) continue;
        const yTop = toY(band.high);
        const yBottom = toY(band.low);
        const top = Math.min(yTop, yBottom);
        const bottom = Math.max(yTop, yBottom);
        if (bottom < 0 || top > chartHeight) continue;
        out.push({ x1: Math.max(0, x1), x2: Math.min(chartWidth, x2), top, bottom, band });
    }
    return out;
}

export function renderPriceBands(ctx, spec, chart, chartWidth, chartHeight) {
    if (!spec || !spec.bands?.length) return null;
    const toY = price => priceToY(price, chartHeight, chart.view, chart.options.scaleType);
    const toX = ms => chart.getXForTime(ms);
    const placed = layoutPriceBands(spec.bands, toX, toY, Date.now(), chartWidth, chartHeight);
    if (!placed.length) return null;
    const max = spec.max || percentile(placed.map(p => p.band.value), 0.98) || 1;
    const colors = spec.colors || DEFAULT_BAND_COLORS;
    ctx.save();
    // Smallest first, so where bands overlap the brighter one is on top.
    placed.sort((a, b) => a.band.value - b.band.value);
    // A line through the middle of each band rather than the band itself: the
    // amount sits at prices inside it, not spread across it, and a stack of
    // thin lines leaves the candles readable where whole bands would bury them.
    const thickness = spec.thickness ?? 3;
    for (const p of placed) {
        const height = Math.max(1, Math.min(thickness, p.bottom - p.top));
        const mid = (p.top + p.bottom) / 2;
        ctx.fillStyle = bandColor(bandShade(p.band.value, max), colors);
        ctx.globalAlpha = spec.opacity ?? 0.9;
        ctx.fillRect(p.x1, mid - height / 2, p.x2 - p.x1, height);
    }
    ctx.restore();
    return { placed, max, thickness };
}

// The band nearest (x, y) within `slop` px of its line, the brighter one on a
// tie: the lines are a few px thick, too thin to have to land on exactly.
export function hitPriceBands(layout, x, y, slop = 5) {
    if (!layout) return null;
    let best = null;
    let bestGap = Infinity;
    for (const p of layout.placed) {
        if (x < p.x1 || x > p.x2) continue;
        const half = Math.max(0.5, Math.min(layout.thickness ?? 3, p.bottom - p.top) / 2);
        const gap = Math.max(0, Math.abs(y - (p.top + p.bottom) / 2) - half);
        if (gap > slop) continue;
        if (gap < bestGap || (gap === bestGap && p.band.value > best.band.value)) {
            best = p;
            bestGap = gap;
        }
    }
    return best ? best.band : null;
}

function hexRgb(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
}
