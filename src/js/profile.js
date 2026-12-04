import { priceToY } from './utils.js';

// A price profile: horizontal bars against the price axis, an amount per price
// band, the way a volume profile or a liquidation map is drawn. The chart only
// draws it; what the bands hold is the host's, handed in with
// chart.setPriceProfile():
//
//   {
//     bins: [{ low, high, below, above, count,     // price band, two amounts
//              belowLight, aboveLight }],        // optional: a second, lesser
//                                                // kind of each, drawn paler
//                                                // beyond it on the same bar
//     refPrice: 49500,         // optional: a line, and where the cumulative
//                              // curves start (below sums downward, above up)
//     belowColor, aboveColor,  // bar fills; the curves use them opaque
//     belowLightColor, aboveLightColor,  // the paler fills
//     label: 'Liquidations',   // optional, at the top of the bars
//     maxWidth: 0.22,          // share of the plot width the longest bar takes
//     cumulative: true,        // draw the two running totals
//     minRowPx: 4,             // thinnest row on screen; thinner bands merge
//   }
//
// `below` and `above` are named for where they usually sit against refPrice,
// but a band may carry both; they stack.

// Bands thinner than this on screen are merged with their neighbours into rows
// of this height, so a zoomed-out chart shows totals rather than hairlines.
export const PROFILE_MIN_ROW_PX = 4;

// Rows to draw: bands mapped to the screen and merged where too thin. Pure, so
// it can be tested without a canvas; `toY` maps a price to a y.
export function layoutPriceProfile(bins, toY, chartHeight, minRowPx = PROFILE_MIN_ROW_PX) {
    const placed = [];
    for (const bin of bins || []) {
        const y1 = toY(bin.high);
        const y2 = toY(bin.low);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        if (bottom < 0 || top > chartHeight) continue;
        placed.push({ top, bottom, bin });
    }
    if (!placed.length) return [];
    const thinnest = Math.min(...placed.map(p => p.bottom - p.top));
    const rows = new Map();
    for (const { top, bottom, bin } of placed) {
        let key;
        let rowTop;
        let rowBottom;
        if (thinnest >= minRowPx) {
            key = `${top}`;
            rowTop = top;
            rowBottom = bottom;
        } else {
            const index = Math.floor(((top + bottom) / 2) / minRowPx);
            key = index;
            rowTop = index * minRowPx;
            rowBottom = rowTop + minRowPx;
        }
        let row = rows.get(key);
        if (!row) {
            row = {
                top: rowTop, bottom: rowBottom, below: 0, above: 0, belowLight: 0, aboveLight: 0,
                count: 0, low: bin.low, high: bin.high, bins: [],
            };
            rows.set(key, row);
        }
        row.below += bin.below || 0;
        row.above += bin.above || 0;
        row.belowLight += bin.belowLight || 0;
        row.aboveLight += bin.aboveLight || 0;
        row.count += bin.count || 0;
        row.low = Math.min(row.low, bin.low);
        row.high = Math.max(row.high, bin.high);
        row.bins.push(bin);
    }
    return [...rows.values()].sort((a, b) => a.top - b.top);
}

// Running totals out from refPrice: above it summed upward (rows by rising
// price), below it summed downward. Each point is { y, total }.
export function cumulativeCurves(rows, refY) {
    const up = [];
    const down = [];
    let sum = 0;
    for (const row of [...rows].filter(r => r.bottom <= refY + 1e-9).sort((a, b) => b.top - a.top)) {
        sum += rowTotal(row);
        up.push({ y: row.top, total: sum });
    }
    sum = 0;
    for (const row of [...rows].filter(r => r.top >= refY - 1e-9).sort((a, b) => a.top - b.top)) {
        sum += rowTotal(row);
        down.push({ y: row.bottom, total: sum });
    }
    return { up, down };
}

export function renderPriceProfile(ctx, profile, view, chartWidth, chartHeight, scaleType, hoverRow = null) {
    if (!profile || !profile.bins?.length) return null;
    const toY = price => priceToY(price, chartHeight, view, scaleType);
    const minRowPx = profile.minRowPx ?? PROFILE_MIN_ROW_PX;
    const rows = layoutPriceProfile(profile.bins, toY, chartHeight, minRowPx);
    if (!rows.length) return null;
    const maxWidth = chartWidth * (profile.maxWidth ?? 0.22);
    const largest = Math.max(...rows.map(rowTotal), 1e-12);
    const right = chartWidth;
    const belowColor = profile.belowColor || 'rgba(34, 197, 94, 0.45)';
    const aboveColor = profile.aboveColor || 'rgba(239, 68, 68, 0.45)';
    const belowLightColor = profile.belowLightColor || 'rgba(34, 197, 94, 0.2)';
    const aboveLightColor = profile.aboveLightColor || 'rgba(239, 68, 68, 0.2)';

    ctx.save();
    for (const row of rows) {
        const height = Math.max(1, row.bottom - row.top - (row.bottom - row.top > 3 ? 1 : 0));
        const hovered = hoverRow && hoverRow.top === row.top && hoverRow.bottom === row.bottom;
        ctx.globalAlpha = hovered ? 1 : 0.85;
        // Out from the axis: below, its paler part, above, its paler part.
        let x = right;
        for (const [amount, color] of [[row.below, belowColor], [row.belowLight, belowLightColor],
            [row.above, aboveColor], [row.aboveLight, aboveLightColor]]) {
            const width = (amount / largest) * maxWidth;
            if (width <= 0) continue;
            x -= width;
            ctx.fillStyle = color;
            ctx.fillRect(x, row.top, width, height);
        }
        if (hovered) {
            ctx.globalAlpha = 1;
            ctx.strokeStyle = profile.hoverColor || 'rgba(255, 255, 255, 0.7)';
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, row.top + 0.5, Math.max(1, right - x - 1), Math.max(1, height - 1));
        }
    }
    ctx.globalAlpha = 1;

    const refY = profile.refPrice ? toY(profile.refPrice) : null;
    if (refY !== null && profile.cumulative !== false) {
        const { up, down } = cumulativeCurves(rows, refY);
        const peak = Math.max(up.at(-1)?.total || 0, down.at(-1)?.total || 0, 1e-12);
        const drawCurve = (points, color) => {
            if (!points.length) return;
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(right, refY);
            for (const p of points) ctx.lineTo(right - (p.total / peak) * maxWidth, p.y);
            ctx.stroke();
        };
        drawCurve(up, profile.aboveLineColor || opaque(aboveColor));
        drawCurve(down, profile.belowLineColor || opaque(belowColor));
    }

    if (profile.label) {
        ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillStyle = profile.labelColor || 'rgba(183, 194, 216, 0.85)';
        ctx.fillText(profile.label, right - 6, 6);
    }
    ctx.restore();
    return { rows, right, maxWidth, largest, minRowPx };
}

// The row under (x, y), or null: anywhere across the bars' full width counts,
// not only on a bar, so a short bar is as easy to point at as a long one. A
// pointer in a gap between rows takes the nearest within `slop` px, so thin
// rows don't need pixel aim (a finger has none).
export function hitPriceProfile(layout, x, y, slop = 6) {
    if (!layout) return null;
    if (x < layout.right - layout.maxWidth || x > layout.right) return null;
    const inside = layout.rows.find(r => y >= r.top && y < r.bottom);
    if (inside) return inside;
    let best = null;
    let bestGap = slop;
    for (const r of layout.rows) {
        const gap = y < r.top ? r.top - y : y - r.bottom;
        if (gap <= bestGap) {
            best = r;
            bestGap = gap;
        }
    }
    return best;
}

function rowTotal(row) {
    return row.below + row.above + (row.belowLight || 0) + (row.aboveLight || 0);
}

function opaque(color) {
    const m = /rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(color || '');
    return m ? `rgb(${m[1].trim()}, ${m[2].trim()}, ${m[3].trim()})` : color;
}
