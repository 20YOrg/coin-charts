// The width of the price axis. Wide screens keep the default; on a phone the chart
// fits it to its own labels (see Chart.updateAxisMargin). An exported `let` is a
// live binding, so every module that imports it reads the current width. Hosts
// must read it off the module each time too, not copy it once.
export const DEFAULT_AXIS_MARGIN = 74;
export let AXIS_MARGIN = DEFAULT_AXIS_MARGIN;
export function setAxisMargin(width) {
    AXIS_MARGIN = width;
}
export const TIME_AXIS_HEIGHT = 24;
export const LABEL_MARGIN = 30;
export const CANDLE_SPACING = 2;
export const PRICE_STEPS = 5;
const DRAWING_TYPES = ['finite', 'infinite', 'horizontal', 'vertical', 'fibonacci', 'measure', 'rectangle', 'ellipse'];
// Shapes are stored as two opposite corners, point1 and point2.
export const SHAPE_TYPES = ['rectangle', 'ellipse'];

// An alarm is not its own drawing type: it is a horizontal line carrying an extra
// `alarm` field, so every geometry path (time anchoring, interval remapping, hit
// testing, dragging, axis labels) keeps working untouched.
export const ALARM_DIRECTIONS = ['above', 'below'];
export const ALARM_STATES = ['armed', 'triggered', 'paused'];

export function createAlarmId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `alarm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// `important` is just a user-set mark that travels with the line. The library never
// maps it to a sound; the host decides what an important alarm sounds like.
function normalizeAlarm(alarm) {
    if (!alarm || typeof alarm !== 'object') return null;
    if (!ALARM_DIRECTIONS.includes(alarm.direction)) return null;
    return {
        id: typeof alarm.id === 'string' && alarm.id ? alarm.id : createAlarmId(),
        direction: alarm.direction,
        state: ALARM_STATES.includes(alarm.state) ? alarm.state : 'armed',
        important: Boolean(alarm.important),
    };
}

export const DAY_MS = 86400000;

const INTERVAL_UNIT_MS = {
    m: 60000,
    h: 3600000,
    D: DAY_MS,
    W: 7 * DAY_MS,
};

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const HAS_ZONE_PATTERN = /[Zz]$|[+-]\d{2}:?\d{2}$/;

// Accepts "YYYY-MM-DD", an ISO datetime ("YYYY-MM-DDTHH:MM:SSZ"), a Date, or epoch ms.
// Naive datetimes are read as UTC so sub-daily candles never shift with the viewer's zone.
export function parseDateUTC(value) {
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        const date = new Date(value);
        return isNaN(date.getTime()) ? null : date;
    }
    if (!value || typeof value !== 'string') return null;

    const dateOnly = DATE_ONLY_PATTERN.exec(value);
    if (dateOnly) {
        const [, year, month, day] = dateOnly.map(Number);
        if (!year || !month || !day) return null;
        const date = new Date(Date.UTC(year, month - 1, day));
        return isNaN(date.getTime()) ? null : date;
    }

    const date = new Date(HAS_ZONE_PATTERN.test(value) ? value : `${value}Z`);
    return isNaN(date.getTime()) ? null : date;
}

export function toISODate(date) {
    return date.toISOString().split('T')[0];
}

export function toISOTime(date) {
    return `${date.toISOString().slice(0, 19)}Z`;
}

// Months are calendar-based, so they carry no fixed `ms`; every other unit does.
export function parseIntervalSpec(interval) {
    const match = /^(\d+)(m|h|D|W|M)$/.exec(typeof interval === 'string' ? interval : '');
    if (!match) return { amount: 1, unit: 'D', ms: DAY_MS };

    const amount = Number.parseInt(match[1], 10);
    const unit = match[2];
    if (!amount) return { amount: 1, unit: 'D', ms: DAY_MS };

    const unitMs = INTERVAL_UNIT_MS[unit];
    return { amount, unit, ms: unitMs ? amount * unitMs : null };
}

export function isSubDailySpec(spec) {
    return Boolean(spec) && spec.ms !== null && spec.ms < DAY_MS;
}

// Sub-daily buckets need the time-of-day preserved in the key; daily and coarser do not.
export function toIntervalKey(date, spec) {
    return isSubDailySpec(spec) ? toISOTime(date) : toISODate(date);
}

export function formatDuration(ms) {
    const absolute = Math.abs(ms);
    if (absolute >= DAY_MS) return `${Math.round(absolute / DAY_MS)}d`;
    if (absolute >= 3600000) return `${Math.round(absolute / 3600000)}h`;
    return `${Math.max(1, Math.round(absolute / 60000))}m`;
}

export function formatTimeOfDay(date) {
    return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

export function addMonthsClamped(date, monthDelta) {
    const targetMonth = date.getUTCMonth() + monthDelta;
    const targetYear = date.getUTCFullYear() + Math.floor(targetMonth / 12);
    const normalizedMonth = ((targetMonth % 12) + 12) % 12;
    const daysInTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
    const targetDay = Math.min(date.getUTCDate(), daysInTargetMonth);
    return new Date(Date.UTC(targetYear, normalizedMonth, targetDay));
}

export function generateMonthTicks(startDateStr, endDateStr) {
    const startDate = parseDateUTC(startDateStr);
    const endDate = parseDateUTC(endDateStr);
    if (!startDate || !endDate || startDate > endDate) return [];

    const ticks = [];
    let cursor = new Date(startDate.getTime());
    while (cursor <= endDate) {
        ticks.push(toISODate(cursor));
        const next = addMonthsClamped(cursor, 1);
        if (next.getTime() === cursor.getTime()) break;
        cursor = next;
    }

    const endISO = toISODate(endDate);
    if (ticks[ticks.length - 1] !== endISO) {
        ticks.push(endISO);
    }

    return ticks;
}

export function distanceToLineSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return Math.sqrt((px - x1) ** 2 + (py - y1) ** 2);
    let t = ((px - x1) * dx + (py - y1) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return Math.sqrt((px - projX) ** 2 + (py - projY) ** 2);
}

export function isValidDrawingPoint(point) {
    return point
        && Number.isFinite(point.x)
        && Number.isFinite(point.y);
}

export function sanitizeDrawingPoint(point) {
    if (!isValidDrawingPoint(point)) return null;
    return {
        x: point.x,
        y: point.y,
        ...(typeof point.time === 'string' ? { time: point.time } : {}),
    };
}

// Sloped lines drawn before paste-grouping existed: copies of one line share its
// slope to the last digit (pasting and dragging shift both ends by the same
// amount), which no two lines drawn by hand ever do. Those become a group.
// Flat lines are left alone: equal slopes of zero say nothing. Lines already in
// a group keep it. Returns how many lines were given a group.
export function groupParallelDrawings(lines, makeId = createAlarmId) {
    const buckets = new Map();
    lines.forEach((line) => {
        if (!line || line.groupId || (line.type !== 'finite' && line.type !== 'infinite')) return;
        const a = line.type === 'finite' ? line.start : line.point1;
        const b = line.type === 'finite' ? line.end : line.point2;
        if (!a || !b) return;
        const ta = Date.parse(a.time);
        const tb = Date.parse(b.time);
        const dx = Number.isFinite(ta) && Number.isFinite(tb) ? (tb - ta) / DAY_MS : b.x - a.x;
        if (!Number.isFinite(dx) || Math.abs(dx) < 1e-9) return;
        const log = line.scaleType === 'logarithmic';
        if (log && (a.y <= 0 || b.y <= 0)) return;
        const dy = log ? Math.log(b.y) - Math.log(a.y) : b.y - a.y;
        const slope = dy / dx;
        if (!Number.isFinite(slope) || slope === 0) return;
        const key = `${line.type}|${log ? 'log' : 'lin'}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push({ line, slope });
    });
    let grouped = 0;
    buckets.forEach((entries) => {
        const groups = [];
        entries.forEach((entry) => {
            const match = groups.find(group => Math.abs(group.slope - entry.slope) <= Math.abs(group.slope) * 1e-6);
            if (match) match.members.push(entry.line);
            else groups.push({ slope: entry.slope, members: [entry.line] });
        });
        groups.forEach((group) => {
            if (group.members.length < 2) return;
            const groupId = makeId();
            group.members.forEach((line) => { line.groupId = groupId; });
            grouped += group.members.length;
        });
    });
    return grouped;
}

export function normalizeDrawing(line) {
    if (!line || typeof line !== 'object') return null;
    const knownType = DRAWING_TYPES.includes(line.type) ? line.type : null;
    const inferredType = knownType
        || (isValidDrawingPoint(line.start) && isValidDrawingPoint(line.end) ? 'finite' : null)
        || (isValidDrawingPoint(line.point1) && isValidDrawingPoint(line.point2) ? 'infinite' : null)
        || (isValidDrawingPoint(line.point1) ? 'horizontal' : null);

    const base = {
        type: inferredType,
        scaleType: line.scaleType === 'logarithmic' ? 'logarithmic' : 'linear',
        color: typeof line.color === 'string' ? line.color : '#2962ff',
        width: Number.isFinite(line.width) ? line.width : 2,
        style: ['solid', 'dashed', 'dotted'].includes(line.style) ? line.style : 'solid',
        text: typeof line.text === 'string' ? line.text : '',
        textColor: typeof line.textColor === 'string' ? line.textColor : '#131722',
        textBold: Boolean(line.textBold),
        textSize: Number.isFinite(line.textSize) ? Math.min(32, Math.max(8, line.textSize)) : 12,
        textOffsetX: Number.isFinite(line.textOffsetX) ? Math.max(-240, Math.min(240, line.textOffsetX)) : 0,
        textOffsetY: Number.isFinite(line.textOffsetY) ? Math.max(-180, Math.min(180, line.textOffsetY)) : 0,
        locked: Boolean(line.locked),
        // Only horizontal lines can carry an alarm; anything else drops it.
        alarm: inferredType === 'horizontal' ? normalizeAlarm(line.alarm) : null,
    };
    // Drawings pasted from one another share a group: any number of them, any spacing.
    if (typeof line.groupId === 'string' && line.groupId) base.groupId = line.groupId.slice(0, 64);

    if (inferredType === 'finite' && isValidDrawingPoint(line.start) && isValidDrawingPoint(line.end)) {
        return { ...base, start: sanitizeDrawingPoint(line.start), end: sanitizeDrawingPoint(line.end) };
    }

    if ((inferredType === 'infinite' || inferredType === 'fibonacci' || inferredType === 'measure' || SHAPE_TYPES.includes(inferredType)) && isValidDrawingPoint(line.point1) && isValidDrawingPoint(line.point2)) {
        return { ...base, point1: sanitizeDrawingPoint(line.point1), point2: sanitizeDrawingPoint(line.point2) };
    }

    if ((inferredType === 'horizontal' || inferredType === 'vertical') && isValidDrawingPoint(line.point1)) {
        return { ...base, point1: sanitizeDrawingPoint(line.point1) };
    }

    return null;
}

export function getLineParameters(line, scaleType = 'linear') {
    if (!line) {
        console.warn('Invalid line for parameters:', line);
        return { m: 0, b: 0 };
    }
    let x1, y1, x2, y2;
    if (line.type === 'infinite') {
        x1 = line.point1?.x ?? 0;
        y1 = line.point1?.y ?? 0;
        x2 = line.point2?.x ?? 0;
        y2 = line.point2?.y ?? 0;
    } else {
        x1 = line.start?.x ?? 0;
        y1 = line.start?.y ?? 0;
        x2 = line.end?.x ?? 0;
        y2 = line.end?.y ?? 0;
    }
    let m, b;
    const dx = x2 - x1;
    const lineScaleType = line.scaleType || scaleType;
    if (Math.abs(dx) < 0.0001) {
        m = Infinity;
        b = x1;
    } else if (lineScaleType === 'logarithmic') {
        const logY1 = Math.log10(Math.max(y1, 1e-10));
        const logY2 = Math.log10(Math.max(y2, 1e-10));
        m = (logY2 - logY1) / dx;
        b = logY1 - m * x1;
    } else {
        m = (y2 - y1) / dx;
        b = y1 - m * x1;
    }
    return { m, b };
}

export function getDrawingPointX(chart, point, candleWidth = null, spacing = null) {
    if (!point) return 0;
    if (Number.isFinite(point.x)) return point.x;
    if (!point.time || !chart?.getIndexForDate) return 0;

    const date = parseDateUTC(point.time);
    const index = chart.getIndexForDate(date);
    const resolvedIndex = Number.isFinite(index) && index >= 0
        ? index
        : chart.getNearestIndex?.(point.time);
    if (!Number.isFinite(resolvedIndex) || resolvedIndex < 0) return point.x ?? 0;

    const resolvedCandleWidth = candleWidth ?? chart.getCandleWidth?.() ?? 0;
    const resolvedSpacing = spacing ?? chart.getBarSpacing?.() ?? CANDLE_SPACING;
    const slotWidth = resolvedCandleWidth + resolvedSpacing;
    const centerOffset = slotWidth > 0 ? resolvedCandleWidth / 2 / slotWidth : 0;
    return resolvedIndex + centerOffset;
}

export function getLinePoints(chart, line, width, height, candleWidth, spacing, numPoints) {
    if (!chart || !chart.view || !chart.dataManager || !line) {
        console.error('Invalid arguments for getLinePoints:', { chart, line });
        return [];
    }
    const points = [];
    let xMin, xMax;
    const slotWidth = candleWidth + spacing;
    const chartWidth = width - AXIS_MARGIN;
    const startX = getDrawingPointX(chart, line.start, candleWidth, spacing);
    const endX = getDrawingPointX(chart, line.end, candleWidth, spacing);
    const point1X = getDrawingPointX(chart, line.point1, candleWidth, spacing);
    const point2X = getDrawingPointX(chart, line.point2, candleWidth, spacing);
    const lineForMath = line.type === 'infinite'
        ? {
            ...line,
            point1: line.point1 ? { ...line.point1, x: point1X } : line.point1,
            point2: line.point2 ? { ...line.point2, x: point2X } : line.point2,
        }
        : {
            ...line,
            start: line.start ? { ...line.start, x: startX } : line.start,
            end: line.end ? { ...line.end, x: endX } : line.end,
        };
    const viewMin = -chart.view.offsetX / slotWidth;
    const viewMax = (chartWidth - chart.view.offsetX) / slotWidth;
    // Sample across the visible span, so the sample spacing follows the zoom.
    // A finite line is clipped to the part of it that is on screen; sampling its
    // whole length instead leaves gaps at both ends once it is wider than the
    // viewport, and drops below two points entirely when zoomed in far enough.
    // No slack past the viewport edges: those samples are discarded by the
    // in-viewport test below, which just reopens the same gaps.
    if (line.type === 'infinite') {
        xMin = viewMin;
        xMax = viewMax;
    } else {
        xMin = Math.max(Math.min(startX, endX), viewMin);
        xMax = Math.min(Math.max(startX, endX), viewMax);
        if (xMin > xMax) return [];
    }
    const lineScaleType = line.scaleType || chart.options.scaleType;
    const { m, b } = getLineParameters(lineForMath, lineScaleType);
    const dx = xMax === xMin ? 0.0001 : (xMax - xMin) / (numPoints - 1);

    if (m === Infinity) {
        // A vertical line has this one x and nothing else, so losing it to the
        // bounds test drops the whole line rather than shortening it. The left
        // edge already carries a candleWidth of slack; give the right edge half a
        // pixel so a line sitting on the edge cannot round its way off screen.
        const rawCanvasX = b * slotWidth + chart.view.offsetX;
        if (rawCanvasX >= -candleWidth && rawCanvasX <= chartWidth + 0.5) {
            const canvasX = Math.min(rawCanvasX, chartWidth);
            points.push({ x: canvasX, y: 0 });
            points.push({ x: canvasX, y: height });
        }
    } else {
        for (let i = 0; i < numPoints; i++) {
            const isFirst = i === 0;
            const isLast = i === numPoints - 1;
            // Land the last sample exactly on xMax rather than accumulating dx.
            const x = isLast ? xMax : xMin + i * dx;
            let price;
            if (lineScaleType === 'logarithmic') {
                price = Math.pow(10, m * x + b);
            } else {
                price = m * x + b;
            }
            // viewMin/viewMax are pixels divided by slotWidth; multiplying back
            // does not always land exactly on 0 / chartWidth. A hair over
            // chartWidth would fail the bounds test below and leave the line one
            // sample interval short of the right edge, so pin the two end
            // samples to the edges they are meant to sit on. Both are no-ops for
            // a segment whose ends fall inside the viewport.
            let canvasX = x * slotWidth + chart.view.offsetX;
            if (isLast) canvasX = Math.min(canvasX, chartWidth);
            if (isFirst) canvasX = Math.max(canvasX, 0);
            const canvasY = priceToY(price, height, chart.view, chart.options.scaleType);
            if (canvasX >= -candleWidth && canvasX <= width - AXIS_MARGIN && isFinite(canvasY)) {
                points.push({ x: canvasX, y: canvasY });
            }
        }
    }
    return points;
}

export function priceToY(price, height, view, scaleType) {
    if (scaleType === 'logarithmic') {
        const logPrice = Math.log10(Math.max(price, 1e-10));
        const logRange = Math.max(view.maxLogPrice - view.minLogPrice, 1e-10);
        const normalized = (logPrice - view.minLogPrice) / logRange;
        return height - normalized * height * view.scaleY + view.offsetY;
    } else {
        const priceRange = Math.max(view.maxPrice - view.minPrice, 1e-10);
        const normalized = (price - view.minPrice) / priceRange;
        return height - normalized * height * view.scaleY + view.offsetY;
    }
}

export function yToPrice(y, height, view, scaleType) {
    const normalizedY = (height - (y - view.offsetY)) / (height * view.scaleY);
    if (scaleType === 'logarithmic') {
        const logRange = Math.max(view.maxLogPrice - view.minLogPrice, 1e-10);
        const logPrice = view.minLogPrice + normalizedY * logRange;
        return Math.max(Math.pow(10, logPrice), 1e-10);
    } else {
        const priceRange = Math.max(view.maxPrice - view.minPrice, 1e-10);
        return view.minPrice + normalizedY * priceRange;
    }
}

export function formatDate(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return '';
    const date = parseDateUTC(dateStr);
    if (!date) return '';
    return DATE_ONLY_PATTERN.test(dateStr)
        ? toISODate(date)
        : `${toISODate(date)} ${formatTimeOfDay(date)}`;
}

export function debounce(func, wait) {
    let timeout;
    return function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), wait);
    };
}
