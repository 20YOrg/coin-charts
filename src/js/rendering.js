import { priceToY, yToPrice, formatDate, toIntervalKey, parseDateUTC, formatDuration, getLinePoints, getDrawingPointX, SHAPE_TYPES, AXIS_MARGIN, TIME_AXIS_HEIGHT, CANDLE_SPACING } from './utils.js';

// Amber, not red/green: those already mean candle up/down, and reusing them makes
// the chart harder to read. Colour says "this is an alarm"; the arrow says which way.
const ALARM_COLOR = '#f59e0b';
const ALARM_TRIGGERED_COLOR = '#6b7280';

// The price axis on a phone: one size of text and one shape of label for ticks,
// last price, lines, alarms and crosshair. Chart.updateAxisMargin fits the axis
// width to these, so the numbers live in one place.
const AXIS_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
export const AXIS_LABEL = {
    font: `400 11px ${AXIS_FONT_FAMILY}`,
    textX: 6,
    endPad: 3,
    // Room after an alarm's price for its arrow.
    alarmEndPad: 13,
    arrowGap: 3,
    arrowScale: 0.8,
    // Still wide enough for a finger to drag the scale.
    minMargin: 44,
    height: 20,
    radius: 3,
    // How close a tick may come to the middle of a label before it is left out.
    tickClearance: 16,
    // Gap between a label and the edge of the screen.
    inset: 2,
};
// The same labels on a wide screen, where the axis keeps its default width.
export const AXIS_LABEL_WIDE = {
    font: `400 12px ${AXIS_FONT_FAMILY}`,
    textX: 8,
    arrowGap: 5,
    arrowScale: 1,
    height: 24,
    radius: 3,
    tickClearance: 18,
    // As wide as the last price label.
    inset: 4,
};

// Where the labels on the price axis go, by line. The last price keeps its place;
// the label of an alarm or a line that would overlap another moves away from it, just
// far enough to clear. Higher prices go up and lower ones down, nearest first, so the
// order still reads right. The line and its bell stay at the true price, so a label never strays far from
// them; with no room left it stays put, under the last price.
export function placeAxisLabels(axisLines, lastY, chartHeight, { height }) {
    const step = height + 2;
    const maxShift = step * 3;
    const top = 1 + height / 2;
    const bottom = chartHeight - 1 - height / 2;
    const clamp = y => Math.max(top, Math.min(bottom, y));
    const positions = new Map();
    const taken = lastY >= 0 && lastY <= chartHeight ? [clamp(lastY)] : [];
    [...axisLines]
        .sort((a, b) => Math.abs(a.y - lastY) - Math.abs(b.y - lastY))
        .forEach(({ line, y }) => {
            const goesUp = y === lastY ? line.alarm?.direction === 'above' : y < lastY;
            const home = clamp(y);
            const isTaken = at => other => Math.abs(other - at) < step - 0.001;
            let place = home;
            for (let blocker = taken.find(isTaken(place)); blocker !== undefined; blocker = taken.find(isTaken(place))) {
                place = goesUp ? blocker - step : blocker + step;
            }
            if (place < top || place > bottom || Math.abs(place - home) > maxShift) place = home;
            positions.set(line, place);
            taken.push(place);
        });
    return positions;
}

export function drawAxisPill(ctx, label, y, chartWidth, chartHeight, { fill, text, stroke = null, arrow = null, size = AXIS_LABEL }) {
    const { font, textX, arrowGap, arrowScale, height, radius, inset } = size;
    const top = Math.round(Math.max(1, Math.min(chartHeight - height - 1, y - height / 2)));
    const width = AXIS_MARGIN - inset;
    const centerY = top + height / 2;
    ctx.setLineDash([]);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(chartWidth, top, width, height, radius);
    ctx.fill();
    if (stroke) {
        // Half a pixel in, so the outline is inside the same box as a filled label.
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(chartWidth + 0.5, top + 0.5, width - 1, height - 1, radius);
        ctx.stroke();
    }
    // Every price starts on the same line as the ticks and in the same font, so the
    // digits line up down the axis. An alarm's arrow follows close behind its price.
    ctx.fillStyle = text;
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    // The width limit squeezes a price too long for the axis instead of cutting it.
    const arrowHalf = 3.2 * arrowScale;
    const room = width - textX - (arrow ? arrowHalf * 2 + 4 : 1);
    ctx.fillText(label, chartWidth + textX, centerY, room);
    if (arrow) {
        const textEnd = textX + Math.min(room, ctx.measureText(label).width);
        const arrowX = Math.min(textEnd + arrowGap + arrowHalf, width - arrowHalf - 2.5);
        drawAlarmArrow(ctx, chartWidth + arrowX, centerY, arrow, text, arrowScale);
    }
}

function alarmColor(alarm) {
    return alarm?.state === 'triggered' ? ALARM_TRIGGERED_COLOR : ALARM_COLOR;
}

// Bell drawn in a ~12x12 box centred on (cx, cy), then scaled.
function drawBellGlyph(ctx, cx, cy, color, scale = 1, filled = true) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(-3.9, 2.6);
    ctx.lineTo(-2.5, 0.8);
    ctx.lineTo(-2.5, -1.2);
    ctx.arc(0, -1.2, 2.5, Math.PI, 0);
    ctx.lineTo(2.5, 0.8);
    ctx.lineTo(3.9, 2.6);
    ctx.closePath();
    if (filled) ctx.fill();
    else ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 2.6, 1.3, Math.PI * 0.12, Math.PI * 0.88);
    ctx.stroke();
    ctx.restore();
}

function drawBellSlash(ctx, cx, cy, color, scale = 1) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4 * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 4.6 * scale, cy + 4.6 * scale);
    ctx.lineTo(cx + 4.6 * scale, cy - 4.6 * scale);
    ctx.stroke();
    ctx.restore();
}

function drawAlarmCheck(ctx, cx, cy, color, scale = 1) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5 * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 2.6 * scale, cy);
    ctx.lineTo(cx - 0.6 * scale, cy + 2.1 * scale);
    ctx.lineTo(cx + 2.8 * scale, cy - 2.3 * scale);
    ctx.stroke();
    ctx.restore();
}

function drawAlarmArrow(ctx, cx, cy, direction, color, scale = 1) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    if (direction === 'below') {
        ctx.moveTo(cx - 3.2 * scale, cy - 2 * scale);
        ctx.lineTo(cx + 3.2 * scale, cy - 2 * scale);
        ctx.lineTo(cx, cy + 3.2 * scale);
    } else {
        ctx.moveTo(cx - 3.2 * scale, cy + 2 * scale);
        ctx.lineTo(cx + 3.2 * scale, cy + 2 * scale);
        ctx.lineTo(cx, cy - 3.2 * scale);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawStarGlyph(ctx, cx, cy, radius, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? radius : radius * 0.45;
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

// The small round bell marker sitting on the line, at the price-axis end.
function drawAlarmBadge(ctx, x, y, alarm, background) {
    const color = alarmColor(alarm);
    ctx.save();
    if (alarm.state === 'paused') ctx.globalAlpha *= 0.5;
    ctx.setLineDash([]);
    ctx.fillStyle = background;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    drawBellGlyph(ctx, x, y - 0.5, color, 1, alarm.state !== 'triggered');
    if (alarm.state === 'paused') drawBellSlash(ctx, x, y - 0.5, color, 1);
    if (alarm.state === 'triggered') drawAlarmCheck(ctx, x - 13, y, color, 1.1);
    if (alarm.important) {
        // Sits on the badge's shoulder, on its own disc so it reads over the line.
        ctx.fillStyle = background;
        ctx.beginPath();
        ctx.arc(x + 7, y - 7, 5.4, 0, Math.PI * 2);
        ctx.fill();
        drawStarGlyph(ctx, x + 7, y - 7, 4.8, color);
    }
    ctx.restore();
}

// State is expressed on the stroke itself so the halo, handles and text inherit it.
function applyAlarmLineState(ctx, line, alarm) {
    if (alarm.state === 'triggered') {
        ctx.strokeStyle = ALARM_TRIGGERED_COLOR;
        ctx.lineWidth = Math.max(1, (line.width || 2) - 1);
    } else if (alarm.state === 'paused') {
        ctx.globalAlpha *= 0.5;
    }
}

const FIB_LEVELS = [
    { value: 0, label: '0' },
    { value: 0.236, label: '0.236' },
    { value: 0.382, label: '0.382' },
    { value: 0.5, label: '0.5' },
    { value: 0.618, label: '0.618' },
    { value: 0.786, label: '0.786' },
    { value: 1, label: '1' },
];

function formatFibPrice(price) {
    return Math.abs(price) >= 1000
        ? price.toLocaleString('en-US', { maximumFractionDigits: 0 })
        : price.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatMeasureValue(value, chart) {
    if (chart?.formatPrice) return chart.formatPrice(value, formatMeasureValue);
    const abs = Math.abs(value);
    return abs >= 1000
        ? value.toLocaleString('en-US', { maximumFractionDigits: 0 })
        : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatAxisPrice(price, chart) {
    if (chart?.formatPrice) return chart.formatPrice(price, formatAxisPrice);
    return Math.abs(price) >= 1000
        ? price.toLocaleString('en-US', { maximumFractionDigits: 0 })
        : price.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatTradingViewDate(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const day = date.toLocaleDateString('en-US', { day: '2-digit', timeZone: 'UTC' });
    const month = date.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    const year = date.toLocaleDateString('en-US', { year: '2-digit', timeZone: 'UTC' });
    return `${weekday} ${day} ${month} '${year}`;
}

function getDateForChartX(chart, x, slotWidth) {
    if (!chart?.getDateForIndex || !Number.isFinite(x) || !Number.isFinite(slotWidth) || slotWidth <= 0) return null;
    const candleWidth = chart.getCandleWidth?.() ?? 0;
    const centerOffset = candleWidth / 2 / slotWidth;
    const pointX = (x - chart.view.offsetX) / slotWidth;
    const index = Math.round(pointX - centerOffset);
    return chart.getDateForIndex(index);
}

// The price axis is where the eye already is, so this label carries the whole
// identity of an alarm: amber outline, direction arrow, price.
function drawPriceAxisLabel(ctx, price, y, chartWidth, chartHeight, chart, alarm = null) {
    if (!Number.isFinite(price) || !Number.isFinite(y) || y < 0 || y > chartHeight) return;

    // An alarm is outlined, not filled: the bell is already on the line, and the
    // last price stays the one solid block of colour on the axis.
    const size = chart.isCompactViewport() ? AXIS_LABEL : AXIS_LABEL_WIDE;
    const color = alarm?.state === 'triggered' ? '#9ca3af' : ALARM_COLOR;
    ctx.save();
    if (alarm?.state === 'paused') ctx.globalAlpha = 0.5;
    drawAxisPill(ctx, formatAxisPrice(price, chart), y, chartWidth, chartHeight, alarm
        ? { fill: chart.options.background, stroke: color, text: color, arrow: alarm.direction, size }
        : { fill: chart.options.axisLabelBackground, text: chart.options.axisLabelText, size });
    ctx.restore();
}

function drawTimeAxisLabel(ctx, date, x, chartWidth, chartHeight) {
    if (!Number.isFinite(x) || x < 0 || x > chartWidth) return;
    const label = formatTradingViewDate(date);
    if (!label) return;
    const labelHeight = 24;
    const timeAxisCenterY = chartHeight + TIME_AXIS_HEIGHT / 2;

    ctx.save();
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const labelWidth = Math.max(104, ctx.measureText(label).width + 18);
    const labelX = Math.round(Math.max(1, Math.min(chartWidth - labelWidth - 1, x - labelWidth / 2)));
    ctx.fillStyle = ctx.chartOptions?.axisLabelBackground || '#131722';
    ctx.fillRect(labelX, timeAxisCenterY - labelHeight / 2, labelWidth, labelHeight);
    ctx.fillStyle = ctx.chartOptions?.axisLabelText || '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX + labelWidth / 2, timeAxisCenterY);
    ctx.restore();
}

function renderMeasure(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth) {
    const point1 = line.point1;
    const point2 = line.point2;
    if (!point1 || !point2) return;

    const x1 = getDrawingPointX(chart, point1) * slotWidth + chart.view.offsetX;
    const x2 = getDrawingPointX(chart, point2) * slotWidth + chart.view.offsetX;
    const y1 = priceToY(point1.y, chartHeight, chart.view, chart.options.scaleType);
    const y2 = priceToY(point2.y, chartHeight, chart.view, chart.options.scaleType);
    if (![x1, x2, y1, y2].every(Number.isFinite)) return;

    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    const top = Math.min(y1, y2);
    const bottom = Math.max(y1, y2);
    const delta = point2.y - point1.y;
    const percent = point1.y ? (delta / point1.y) * 100 : 0;
    const bars = Math.round(Math.abs(getDrawingPointX(chart, point2) - getDrawingPointX(chart, point1)));
    const date1 = parseDateUTC(point1.time);
    const date2 = parseDateUTC(point2.time);
    const span = date1 && date2 ? formatDuration(date2 - date1) : `${bars}d`;
    const label = `${formatMeasureValue(delta, chart)} (${percent >= 0 ? '+' : ''}${percent.toFixed(2)}%)  ${bars} bars, ${span}`;

    ctx.save();
    const isPositive = delta >= 0;
    const color = isPositive ? '#089981' : '#ff4d5f';
    const fillColor = isPositive ? 'rgba(8, 153, 129, 0.16)' : 'rgba(255, 77, 95, 0.17)';
    const frameColor = isPositive ? 'rgba(8, 153, 129, 0.62)' : 'rgba(255, 77, 95, 0.62)';
    const isHovered = chart.hoveredLineIndex === chart.lines.indexOf(line);
    const rectLeft = Math.max(0, left);
    const rectRight = Math.min(chartWidth, right);
    const rectTop = Math.max(0, top);
    const rectBottom = Math.min(chartHeight, bottom);
    const rectWidth = Math.max(1, rectRight - rectLeft);
    const rectHeight = Math.max(1, rectBottom - rectTop);
    const measureX = rectLeft + rectWidth / 2;
    const measureY = rectTop + rectHeight / 2;

    ctx.fillStyle = fillColor;
    ctx.fillRect(rectLeft, rectTop, rectWidth, rectHeight);

    if (isSelected || isHovered) {
        ctx.strokeStyle = frameColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(Math.round(rectLeft) + 0.5, Math.round(rectTop) + 0.5, rectWidth, rectHeight);
        ctx.setLineDash([]);
    }

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(measureX) + 0.5, rectTop);
    ctx.lineTo(Math.round(measureX) + 0.5, rectBottom);
    ctx.moveTo(rectLeft, Math.round(measureY) + 0.5);
    ctx.lineTo(rectRight, Math.round(measureY) + 0.5);
    ctx.stroke();

    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const labelWidth = ctx.measureText(label).width + 16;
    const labelHeight = 24;
    const labelX = Math.max(4, Math.min(chartWidth - labelWidth - 4, (x1 + x2) / 2 - labelWidth / 2));
    const labelY = Math.max(4, Math.min(chartHeight - labelHeight - 4, top - labelHeight - 8));
    ctx.fillStyle = chart.options.axisLabelBackground;
    ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
    ctx.fillStyle = chart.options.axisLabelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX + labelWidth / 2, labelY + labelHeight / 2);

    if (isSelected) {
        ctx.fillStyle = chart.options.handleFill;
        ctx.strokeStyle = chart.options.handleStroke;
        ctx.lineWidth = 2;
        [point1, point2].forEach((point) => {
            const x = getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX;
            const y = priceToY(point.y, chartHeight, chart.view, chart.options.scaleType);
            ctx.beginPath();
            ctx.arc(x, y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });
    }
    ctx.restore();
}

// The four corners of a shape on screen. point1 and point2 are opposite corners;
// the other two take their date from one and their price from the other.
export function getShapeCorners(chart, line, chartHeight, slotWidth) {
    const { point1, point2 } = line;
    if (!point1 || !point2) return null;
    const x1 = getDrawingPointX(chart, point1) * slotWidth + chart.view.offsetX;
    const x2 = getDrawingPointX(chart, point2) * slotWidth + chart.view.offsetX;
    const y1 = priceToY(point1.y, chartHeight, chart.view, chart.options.scaleType);
    const y2 = priceToY(point2.y, chartHeight, chart.view, chart.options.scaleType);
    if (![x1, x2, y1, y2].every(Number.isFinite)) return null;
    return { x1, y1, x2, y2 };
}

function renderShape(ctx, line, isSelected, chart, chartHeight, slotWidth) {
    const corners = getShapeCorners(chart, line, chartHeight, slotWidth);
    if (!corners) return;
    const { x1, y1, x2, y2 } = corners;
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    const index = chart.lines.indexOf(line);
    const isHovered = index >= 0 && index === chart.hoveredLineIndex;
    const isDragging = isSelected && index >= 0 && (chart.isMovingLine || chart.activeLineHandle);
    const isTouchPulse = isSelected && index >= 0 && chart.touchDragFeedbackUntil && performance.now() < chart.touchDragFeedbackUntil;
    const color = line.color || '#2962ff';
    const lineWidth = line.width || 2;

    ctx.save();
    const baseAlpha = ctx.globalAlpha;
    ctx.beginPath();
    if (line.type === 'ellipse') {
        ctx.ellipse(left + width / 2, top + height / 2, Math.max(0.5, width / 2), Math.max(0.5, height / 2), 0, 0, Math.PI * 2);
    } else {
        ctx.rect(Math.round(left) + 0.5, Math.round(top) + 0.5, Math.round(width), Math.round(height));
    }
    ctx.fillStyle = color;
    ctx.globalAlpha = baseAlpha * 0.14;
    ctx.fill();
    ctx.globalAlpha = baseAlpha;
    if (isSelected || isHovered || isTouchPulse) {
        strokeInteractionHalo(ctx, (isDragging || isTouchPulse) ? 'rgba(41, 98, 255, 0.24)' : 'rgba(41, 98, 255, 0.13)', lineWidth, isDragging || isTouchPulse);
    }
    applyLineStyle(ctx, line);
    ctx.stroke();
    ctx.setLineDash([]);

    // Text sits in the middle of the shape (events.js places its hit box there too).
    const showText = index >= 0 && (line.text || invitesText(chart, index) || index === chart.editingLineTextIndex);
    if (showText) {
        const label = line.text || (index === chart.editingLineTextIndex ? '' : '+ Add text');
        const textSize = line.textSize || 12;
        ctx.save();
        // Drawn at the same lift as line text, which drawEditingCaret assumes.
        const lift = Math.max(8, textSize * 0.65);
        ctx.translate(left + width / 2 + (line.textOffsetX || 0), top + height / 2 + textSize / 2 + lift + (line.textOffsetY || 0));
        ctx.fillStyle = line.text ? (line.textColor || chart.options.axisColor) : '#6fcad7';
        ctx.font = `${line.textBold ? '700' : '400'} ${textSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, 0, -lift);
        if (index === chart.editingLineTextIndex) drawEditingCaret(ctx, line.text || '', textSize);
        ctx.restore();
    }

    if (isSelected) {
        ctx.fillStyle = chart.options.handleFill;
        ctx.strokeStyle = chart.options.handleStroke;
        ctx.lineWidth = 2;
        [[x1, y1], [x2, y2], [x1, y2], [x2, y1]].forEach(([x, y]) => {
            ctx.beginPath();
            ctx.arc(x, y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });
    }
    ctx.restore();
}

function applyLineStyle(ctx, line) {
    ctx.strokeStyle = line.color || '#2962ff';
    ctx.lineWidth = line.width || 2;
    if (line.style === 'dashed') ctx.setLineDash([8, 5]);
    if (line.style === 'dotted') ctx.setLineDash([2, 5]);
}

// Hovering offers "+ Add text", except when the drawings are locked: the halo
// still says the line can be clicked, but there is nothing to edit.
function invitesText(chart, index) {
    return index === chart.hoveredLineIndex && !chart.linesLocked;
}

function strokeInteractionHalo(ctx, color, lineWidth, isStrong = false) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth + (isStrong ? 9 : 6);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
}

function drawStepBadge(ctx, x, y, label, color = '#2962ff') {
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 0.5);
    ctx.restore();
}

function drawTinyStatusLabel(ctx, x, y, text, chartWidth, chartHeight) {
    ctx.save();
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const width = ctx.measureText(text).width + 12;
    const left = Math.max(4, Math.min(chartWidth - width - 4, x + 12));
    const top = Math.max(4, Math.min(chartHeight - 22, y - 34));
    ctx.fillStyle = 'rgba(19, 23, 34, 0.86)';
    ctx.beginPath();
    ctx.roundRect(left, top, width, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + width / 2, top + 10);
    ctx.restore();
}

function drawEditingCaret(ctx, label, textSize) {
    const blinkOn = Math.floor(performance.now() / 530) % 2 === 0;
    if (!blinkOn) return;
    const textWidth = ctx.measureText(label).width;
    const x = label ? textWidth / 2 + 2 : 2;
    const baselineY = -Math.max(8, textSize * 0.65);
    const topY = baselineY - textSize - 2;
    const bottomY = baselineY + 3;
    ctx.save();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = ctx.chartOptions?.handleStroke || '#131722';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, topY);
    ctx.lineTo(x, bottomY);
    ctx.stroke();
    ctx.restore();
}

function renderAxisLine(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth) {
    const point = line.point1;
    if (!point) return;
    let labelPoint = null;
    let handlePoint = null;
    const lineIndex = chart.lines.indexOf(line);
    const isHovered = lineIndex === chart.hoveredLineIndex;
    const isDragging = isSelected && (chart.isMovingLine || chart.activeLineHandle);
    const alarm = line.type === 'horizontal' ? line.alarm : null;
    ctx.save();
    applyLineStyle(ctx, line);
    if (alarm) applyAlarmLineState(ctx, line, alarm);
    ctx.beginPath();
    if (line.type === 'horizontal') {
        const y = priceToY(point.y, chartHeight, chart.view, chart.options.scaleType);
        if (!Number.isFinite(y)) {
            ctx.restore();
            return;
        }
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(chartWidth, Math.round(y) + 0.5);
        const x = Math.max(10, Math.min(chartWidth - 10, getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX));
        labelPoint = { x: x + (line.textOffsetX || 0), y: y + (line.textOffsetY || 0), angle: 0 };
        handlePoint = { x, y };
    } else {
        const x = getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX;
        if (!Number.isFinite(x)) {
            ctx.restore();
            return;
        }
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, chartHeight);
        const y = Math.max(10, Math.min(chartHeight - 10, priceToY(point.y, chartHeight, chart.view, chart.options.scaleType)));
        labelPoint = { x: x + (line.textOffsetX || 0), y: y + (line.textOffsetY || 0), angle: -Math.PI / 2 };
        handlePoint = { x, y };
    }
            const isTouchPulse = lineIndex === chart.selectedLineIndex && chart.touchDragFeedbackUntil && performance.now() < chart.touchDragFeedbackUntil;
            if (isSelected || isHovered || isTouchPulse) {
                strokeInteractionHalo(ctx, (isDragging || isTouchPulse) ? 'rgba(41, 98, 255, 0.24)' : 'rgba(41, 98, 255, 0.13)', line.width || 2, isDragging || isTouchPulse);
            }
    ctx.stroke();
    ctx.setLineDash([]);
    if (alarm && handlePoint) {
        drawAlarmBadge(ctx, chartWidth - 14, handlePoint.y, alarm, chart.options.background);
    }
    if (isSelected && handlePoint) {
        ctx.fillStyle = chart.options.handleFill;
        ctx.strokeStyle = chart.options.handleStroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(handlePoint.x, handlePoint.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
    }
    const showText = labelPoint
        && (line.text || invitesText(chart, lineIndex) || lineIndex === chart.editingLineTextIndex);
    if (showText) {
        const label = line.text || (lineIndex === chart.editingLineTextIndex ? '' : '+ Add text');
        const textSize = line.textSize || 12;
        ctx.save();
        ctx.translate(labelPoint.x, labelPoint.y);
        ctx.rotate(labelPoint.angle);
        ctx.fillStyle = line.text ? (line.textColor || chart.options.axisColor) : '#6fcad7';
        ctx.font = `${line.textBold ? '700' : '400'} ${textSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, 0, -Math.max(8, textSize * 0.65));
        if (lineIndex === chart.editingLineTextIndex) {
            drawEditingCaret(ctx, line.text || '', textSize);
        }
        ctx.restore();
    }
    ctx.restore();
}

function renderFibonacci(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth) {
    const point1 = line.point1;
    const point2 = line.point2;
    if (!point1 || !point2) return;

    const x1 = getDrawingPointX(chart, point1) * slotWidth + chart.view.offsetX;
    const x2 = getDrawingPointX(chart, point2) * slotWidth + chart.view.offsetX;
    const startX = Math.max(0, Math.min(x1, x2));
    const endX = chartWidth;
    const topPrice = point1.y;
    const bottomPrice = point2.y;
    const range = bottomPrice - topPrice;

    ctx.save();
    ctx.lineWidth = line.width || 1;
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    FIB_LEVELS.forEach((level) => {
        const price = topPrice + range * level.value;
        const y = priceToY(price, chartHeight, chart.view, chart.options.scaleType);
        if (!Number.isFinite(y) || y < -20 || y > chartHeight + 20) return;

        ctx.strokeStyle = line.color || (level.value === 0 || level.value === 1 ? '#2962ff' : 'rgba(41, 98, 255, 0.72)');
        ctx.setLineDash(level.value === 0 || level.value === 1 ? [] : [5, 4]);
        ctx.beginPath();
        ctx.moveTo(Math.max(0, startX), Math.round(y) + 0.5);
        ctx.lineTo(endX, Math.round(y) + 0.5);
        ctx.stroke();

        const label = `${level.label}  ${chart.formatPrice(price, formatFibPrice)}`;
        const textX = Math.min(endX - 88, Math.max(6, startX + 6));
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
        const labelWidth = ctx.measureText(label).width + 10;
        ctx.fillRect(textX - 5, y - 9, labelWidth, 18);
        ctx.fillStyle = line.color || '#2962ff';
        ctx.fillText(label, textX, y);
    });

    if (isSelected) {
        ctx.setLineDash([]);
        ctx.strokeStyle = chart.options.handleStroke;
        ctx.fillStyle = chart.options.handleFill;
        ctx.lineWidth = 2;
        [point1, point2].forEach((point) => {
            const x = getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX;
            const y = priceToY(point.y, chartHeight, chart.view, chart.options.scaleType);
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            ctx.beginPath();
            ctx.arc(x, y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });
    }

    ctx.restore();
}

export function renderGrid(ctx, options, data, view, width, height, candleWidth, spacing, priceTicks = [], timeTicks = []) {
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;

    ctx.fillStyle = options.axisBackground;
    ctx.fillRect(chartWidth, 0, AXIS_MARGIN, chartHeight);
    ctx.fillRect(0, chartHeight, width, TIME_AXIS_HEIGHT);

    ctx.strokeStyle = options.gridColor;
    ctx.lineWidth = 1;

    priceTicks.forEach(({ y }) => {
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(chartWidth, Math.round(y) + 0.5);
        ctx.stroke();
    });

    timeTicks.forEach(({ x }) => {
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, chartHeight);
        ctx.stroke();
    });

    ctx.setLineDash([]);
}

// A whole history on a phone puts twenty candles in a pixel, and drawing each one
// makes panning stutter. Below the usual 0.1px a candle, neighbours are drawn as
// one, a quarter of a pixel apart, keeping every high and low.
const CROWDED_SLOT = 0.1;
const MERGED_SLOT = 0.25;

export function mergeCrowdedCandles(data, startIndex, endIndex, slotWidth) {
    const size = slotWidth < CROWDED_SLOT ? Math.max(1, Math.floor(MERGED_SLOT / slotWidth)) : 1;
    const merged = [];
    // Groups start at multiples of `size`, so they do not reshuffle while panning.
    let index = startIndex;
    while (index < endIndex) {
        const next = Math.min(endIndex, (Math.floor(index / size) + 1) * size);
        let { high, low } = data[index];
        for (let i = index + 1; i < next; i++) {
            high = Math.max(high, data[i].high);
            low = Math.min(low, data[i].low);
        }
        merged.push({ index, high, low, open: data[index].open, close: data[next - 1].close });
        index = next;
    }
    return merged;
}

export function renderCandles(ctx, options, data, view, width, height, candleWidth, spacing) {
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const startIndex = Math.max(0, Math.floor(-view.offsetX / (candleWidth + spacing)));
    const endIndex = Math.min(data.length, Math.ceil((width - AXIS_MARGIN - view.offsetX) / (candleWidth + spacing)));

    const slotWidth = candleWidth + spacing;
    const candles = slotWidth < CROWDED_SLOT
        ? mergeCrowdedCandles(data, startIndex, endIndex, slotWidth)
        : data.slice(startIndex, endIndex);
    candles.forEach((candle, i) => {
        const trueIndex = candle.index ?? startIndex + i;
        const x = (trueIndex * (candleWidth + spacing) + view.offsetX);
        if (x < -candleWidth || x > width - AXIS_MARGIN) return;

        const isUp = candle.close >= candle.open;
        ctx.fillStyle = isUp ? options.upColor : options.downColor;

        const highY = priceToY(candle.high, chartHeight, view, options.scaleType);
        const lowY = priceToY(candle.low, chartHeight, view, options.scaleType);
        ctx.beginPath();
        ctx.moveTo(x + candleWidth / 2, highY);
        ctx.lineTo(x + candleWidth / 2, lowY);
        ctx.strokeStyle = ctx.fillStyle;
        ctx.stroke();

        const openY = priceToY(candle.open, chartHeight, view, options.scaleType);
        const closeY = priceToY(candle.close, chartHeight, view, options.scaleType);
        // A doji's open and close can be a fraction of a pixel apart; keep at least a 1px bar
        // so the body still reads as a line across the wick instead of vanishing.
        const bodyHeight = Math.max(1, Math.abs(openY - closeY));
        const bodyY = Math.min(openY, closeY) - (bodyHeight - Math.abs(openY - closeY)) / 2;
        ctx.fillRect(x, bodyY, candleWidth, bodyHeight);
    });
}

export function renderCrosshair(ctx, crosshair, showCrosshair, isDrawingLine, isDrawingInfiniteLine, options, data, view, width, height, candleWidth, spacing) {
    if (!showCrosshair || !crosshair || isDrawingLine || isDrawingInfiniteLine) return;
    const { x, y } = crosshair;
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;

    ctx.strokeStyle = options.crosshairColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, chartHeight);
    ctx.moveTo(0, Math.round(y) + 0.5);
    ctx.lineTo(chartWidth, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
}

export function renderCrosshairAxisLabels(ctx, crosshair, showCrosshair, isDrawingLine, isDrawingInfiniteLine, options, data, view, width, height, candleWidth, spacing, chart = null) {
    if (!showCrosshair || !crosshair || isDrawingLine || isDrawingInfiniteLine) return;
    const { x, y } = crosshair;
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;
    if (!Number.isFinite(y) || y < 0 || y > chartHeight) return;
    const price = yToPrice(y, chartHeight, view, options.scaleType);
    const candleIndex = Number.isInteger(crosshair.candleIndex)
        ? crosshair.candleIndex
        : Math.round((x - view.offsetX - candleWidth / 2) / (candleWidth + spacing));
    if (candleIndex < 0) return;

    const priceText = formatAxisPrice(price, chart);
    const labelHeight = 24;

    drawAxisPill(ctx, priceText, y, chartWidth, chartHeight, {
        fill: options.axisLabelBackground,
        text: options.axisLabelText,
        size: chart?.isCompactViewport?.() ? AXIS_LABEL : AXIS_LABEL_WIDE,
    });

    // The date under the plot looks the same at every size.
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';

    const date = chart?.getDateForIndex?.(candleIndex);
    const timeText = data[candleIndex]?.time
        ? formatDate(data[candleIndex].time)
        : date ? formatDate(toIntervalKey(date, chart.getIntervalSpec())) : '';
    if (!timeText) return;
    const timeWidth = Math.max(72, ctx.measureText(timeText).width + 18);
    const timeX = Math.round(Math.max(1, Math.min(chartWidth - timeWidth - 1, x - timeWidth / 2)));
    const timeAxisCenterY = chartHeight + TIME_AXIS_HEIGHT / 2;
    ctx.fillStyle = options.axisLabelBackground;
    ctx.fillRect(timeX, timeAxisCenterY - labelHeight / 2, timeWidth, labelHeight);
    ctx.fillStyle = options.axisLabelText;
    ctx.textAlign = 'center';
    ctx.fillText(timeText, timeX + timeWidth / 2, timeAxisCenterY);
}

// Drawings sit under the candles so a crowded chart still shows price. Clicking
// one picks out its group (drawings pasted from one another) by fading the rest;
// it all stays under the candles, and only the drag handles come on top.
// Hovering changes nothing. A measure is a readout, not a level: always on top.
const UNPICKED_ALPHA = 0.15;
const PICK_FADE_MS = 220;

// Each drawing eases from wherever it is toward its target, so a click halfway
// through a fade turns it around smoothly instead of jumping.
function easedDrawingAlpha(chart, line, target, now = performance.now()) {
    if (!chart.drawingFades) chart.drawingFades = new WeakMap();
    let fade = chart.drawingFades.get(line);
    if (!fade) {
        fade = { from: target, to: target, start: now - PICK_FADE_MS, value: target };
        chart.drawingFades.set(line, fade);
    }
    if (fade.to !== target) {
        fade.from = fade.value;
        fade.to = target;
        fade.start = now;
    }
    const t = Math.min(1, Math.max(0, (now - fade.start) / PICK_FADE_MS));
    const eased = 1 - Math.pow(1 - t, 3);
    fade.value = fade.from + (fade.to - fade.from) * eased;
    if (t < 1) chart.requestRender?.();
    return fade.value;
}

// The selected drawings: the primary one (selectedLineIndex, which carries the
// toolbar) first, then any shift-clicked onto it. The extras are kept against the
// primary they were added to, so anything that selects some other drawing, or
// nothing, drops them without having to know they exist.
export function getSelectedLines(chart) {
    const primary = chart.selectedLineIndex >= 0 ? chart.lines?.[chart.selectedLineIndex] : null;
    if (!primary) return [];
    const multi = chart.multiSelection;
    if (!multi || multi.primary !== primary) return [primary];
    return [primary, ...multi.extras.filter(line => line !== primary && chart.lines.includes(line))];
}

export function getPickedGroup(chart) {
    const selected = getSelectedLines(chart);
    if (!selected.length) return null;
    return {
        lines: new Set(selected),
        groupIds: new Set(selected.map(line => line.groupId).filter(Boolean)),
    };
}

export function isPickedDrawing(chart, index, picked = getPickedGroup(chart)) {
    if (!picked) return true;
    const line = chart.lines?.[index];
    if (!line) return false;
    return picked.lines.has(line) || (!!line.groupId && picked.groupIds.has(line.groupId));
}

function drawHandle(ctx, chart, x, y, chartWidth, chartHeight) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < -8 || x > chartWidth + 8 || y < -8 || y > chartHeight + 8) return;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
}

// The selected drawing's handles, drawn again above the candles so they can be grabbed.
function renderSelectionHandles(ctx, line, chart, chartWidth, chartHeight, slotWidth) {
    const toX = (point) => getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX;
    const toY = (point) => priceToY(point.y, chartHeight, chart.view, chart.options.scaleType);
    let points = [];
    if (line.type === 'finite') points = [line.start, line.end].filter(Boolean).map(p => [toX(p), toY(p)]);
    else if (line.type === 'infinite' || line.type === 'fibonacci') points = [line.point1, line.point2].filter(Boolean).map(p => [toX(p), toY(p)]);
    else if (SHAPE_TYPES.includes(line.type)) {
        const corners = getShapeCorners(chart, line, chartHeight, slotWidth);
        if (corners) {
            const { x1, y1, x2, y2 } = corners;
            points = [[x1, y1], [x2, y2], [x1, y2], [x2, y1]];
        }
    } else if (line.type === 'horizontal' && line.point1) {
        points = [[Math.max(10, Math.min(chartWidth - 10, toX(line.point1))), toY(line.point1)]];
    } else if (line.type === 'vertical' && line.point1) {
        points = [[toX(line.point1), Math.max(10, Math.min(chartHeight - 10, toY(line.point1)))]];
    }
    if (!points.length) return;
    ctx.save();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.fillStyle = chart.options.handleFill;
    ctx.strokeStyle = chart.options.handleStroke;
    ctx.lineWidth = 2;
    points.forEach(([x, y]) => drawHandle(ctx, chart, x, y, chartWidth, chartHeight));
    ctx.restore();
}

// Every repaint walks every drawing, including the ones drawn months away from
// what is on screen, and building one costs as much off screen as on. Skip the
// ones that cannot reach the viewport. The margin covers what hangs off a
// drawing's own points: its text (offset up to 240px, plus the text itself)
// and a measure's readout box.
const OFFSCREEN_MARGIN = 360;

export function isDrawingOffscreen(chart, line, chartWidth, chartHeight, slotWidth) {
    const [a, b] = line.type === 'finite' ? [line.start, line.end] : [line.point1, line.point2];
    if (!a) return false;
    const toX = (point) => getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX;
    const xa = toX(a);
    if (!Number.isFinite(xa)) return false;
    if (line.type === 'vertical') return xa < -OFFSCREEN_MARGIN || xa > chartWidth + OFFSCREEN_MARGIN;
    // These run across the whole chart whatever their anchors.
    if (line.type === 'infinite' || line.type === 'horizontal' || !b) return false;
    const xb = toX(b);
    if (!Number.isFinite(xb)) return false;
    if (Math.min(xa, xb) > chartWidth + OFFSCREEN_MARGIN) return true;
    // A fibonacci's levels run on to the right edge from its leftmost anchor.
    if (line.type === 'fibonacci') return false;
    if (Math.max(xa, xb) < -OFFSCREEN_MARGIN) return true;
    const scaleType = chart.options.scaleType;
    const ya = priceToY(a.y, chartHeight, chart.view, scaleType);
    const yb = priceToY(b.y, chartHeight, chart.view, scaleType);
    if (!Number.isFinite(ya) || !Number.isFinite(yb)) return false;
    return Math.max(ya, yb) < -OFFSCREEN_MARGIN || Math.min(ya, yb) > chartHeight + OFFSCREEN_MARGIN;
}

export function renderLines(ctx, lines, selectedLineIndex, chart, width, height, candleWidth, spacing, layer = 'all') {
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;
    const slotWidth = candleWidth + spacing;
    ctx.chartOptions = chart.options;
    const picked = getPickedGroup(chart);

    lines.forEach((line, index) => {
        if (!line || (!line.start && !line.point1)) {
            console.warn('Invalid line object at index', index, line);
            return;
        }
        if (chart.isLineHidden(line)) return;
        const onTop = line.type === 'measure';
        // Locked: its group still stands out, but no handles or halo inviting a drag.
        const isSelected = !chart.linesLocked && !!picked?.lines.has(line);
        if (layer === 'over' && !onTop) {
            if (isSelected) {
                try {
                    renderSelectionHandles(ctx, line, chart, chartWidth, chartHeight, slotWidth);
                } catch (e) {
                    console.error('Error rendering handles', index, line, e);
                }
            }
            return;
        }
        if (layer === 'under' && onTop) return;
        if (!isSelected && index !== chart.editingLineTextIndex
            && isDrawingOffscreen(chart, line, chartWidth, chartHeight, slotWidth)) return;
        ctx.save();
        if (!onTop) ctx.globalAlpha *= easedDrawingAlpha(chart, line, isPickedDrawing(chart, index, picked) ? 1 : UNPICKED_ALPHA);
        try {
            if (line.type === 'fibonacci') {
                renderFibonacci(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth);
                return;
            }
            if (line.type === 'measure') {
                renderMeasure(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth);
                return;
            }
            if (SHAPE_TYPES.includes(line.type)) {
                renderShape(ctx, line, isSelected, chart, chartHeight, slotWidth);
                return;
            }
            if (line.type === 'horizontal' || line.type === 'vertical') {
                renderAxisLine(ctx, line, isSelected, chart, chartWidth, chartHeight, slotWidth);
                return;
            }
            const points = getLinePoints(chart, line, width, chartHeight, candleWidth, spacing, 50);
            // Fewer than two points is a line that is off screen: nothing to draw,
            // and nothing to report — warning here logged once per line per repaint.
            if (!points || points.length < 2) return;
            const isHovered = index === chart.hoveredLineIndex;
            const isDragging = isSelected && (chart.isMovingLine || chart.activeLineHandle);
            const isTouchPulse = index === chart.selectedLineIndex && chart.touchDragFeedbackUntil && performance.now() < chart.touchDragFeedbackUntil;
            ctx.strokeStyle = line.color || (isSelected ? '#2962ff' : '#f23645');
            ctx.lineWidth = line.width || (isSelected ? 3 : 2);
            if (line.style === 'dashed') ctx.setLineDash([8, 5]);
            if (line.style === 'dotted') ctx.setLineDash([2, 5]);
            ctx.beginPath();
            // Drawn on the scale it is shown on, a line is straight on screen and
            // its samples all sit on it, so stroke it end to end. Stroking the 50
            // samples instead is the same picture at many times the raster cost:
            // with ~90 lines across a zoomed-out chart the page fell to ~6 fps.
            // Only a line drawn on the other scale bends and needs every sample.
            const straight = (line.scaleType || chart.options.scaleType) === chart.options.scaleType;
            const path = straight ? [points[0], points[points.length - 1]] : points;
            for (let i = 0; i < path.length; i++) {
                const { x, y } = path[i];
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            if (isSelected || isHovered || isTouchPulse) {
                strokeInteractionHalo(ctx, (isDragging || isTouchPulse) ? 'rgba(41, 98, 255, 0.24)' : 'rgba(41, 98, 255, 0.13)', line.width || (isSelected ? 3 : 2), isDragging || isTouchPulse);
            }
            ctx.stroke();
            ctx.setLineDash([]);

            const showLineText = (line.text || invitesText(chart, index) || index === chart.editingLineTextIndex)
                && points.length >= 2;
            if (showLineText) {
                const midIndex = Math.floor(points.length / 2);
                const midPoint = points[midIndex];
                const prevPoint = points[Math.max(0, midIndex - 1)];
                const nextPoint = points[Math.min(points.length - 1, midIndex + 1)];
                let angle = Math.atan2(nextPoint.y - prevPoint.y, nextPoint.x - prevPoint.x);
                if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;
                const label = line.text || (index === chart.editingLineTextIndex ? '' : '+ Add text');
                ctx.save();
                ctx.translate(midPoint.x + (line.textOffsetX || 0), midPoint.y + (line.textOffsetY || 0));
                ctx.rotate(angle);
                ctx.fillStyle = line.text ? (line.textColor || chart.options.axisColor) : '#6fcad7';
                const textSize = line.textSize || 12;
                ctx.font = `${line.textBold ? '700' : '400'} ${textSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'bottom';
                ctx.fillText(label, 0, -Math.max(8, textSize * 0.65));
                if (index === chart.editingLineTextIndex) {
                    drawEditingCaret(ctx, line.text || '', textSize);
                }
                ctx.restore();
            }

            if (isSelected) {
                const anchors = line.type === 'finite'
                    ? [line.start, line.end]
                    : [line.point1, line.point2];
                ctx.save();
                ctx.fillStyle = chart.options.handleFill;
                ctx.strokeStyle = chart.options.handleStroke;
                ctx.lineWidth = 2;
                anchors.forEach((anchor) => {
                    if (!anchor) return;
                    const x = getDrawingPointX(chart, anchor) * slotWidth + chart.view.offsetX;
                    const y = priceToY(anchor.y, chartHeight, chart.view, chart.options.scaleType);
                    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
                    if (x < -8 || x > chartWidth + 8 || y < -8 || y > chartHeight + 8) return;
                    ctx.beginPath();
                    ctx.arc(x, y, 5, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();
                });
                ctx.restore();
            }
        } catch (e) {
            console.error('Error rendering line', index, line, e);
        } finally {
            ctx.restore();
        }
    });
    ctx.lineWidth = 1;
}

export function renderLineAxisLabels(ctx, lines, chart, width, height, candleWidth, spacing) {
    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;
    const slotWidth = candleWidth + spacing;
    ctx.chartOptions = chart.options;

    lines.forEach((line) => {
        if (!line?.point1 || chart.isLineHidden(line)) return;

        if (line.type === 'horizontal') {
            const y = priceToY(line.point1.y, chartHeight, chart.view, chart.options.scaleType);
            if (y < 0 || y > chartHeight) return;
            drawPriceAxisLabel(ctx, line.point1.y, chart.axisLabelPositions?.get(line) ?? y, chartWidth, chartHeight, chart, line.alarm || null);
        } else if (line.type === 'vertical') {
            const x = getDrawingPointX(chart, line.point1) * slotWidth + chart.view.offsetX;
            drawTimeAxisLabel(ctx, getDateForChartX(chart, x, slotWidth), x, chartWidth, chartHeight);
        }
    });

    if (chart.isDrawingVerticalLine && chart.snapPoint) {
        const x = getDrawingPointX(chart, chart.snapPoint, candleWidth, spacing) * slotWidth + chart.view.offsetX;
        drawTimeAxisLabel(ctx, getDateForChartX(chart, x, slotWidth), x, chartWidth, chartHeight);
    }

    if ((chart.isDrawingHorizontalLine || chart.isDrawingAlarm) && chart.snapPoint) {
        const y = priceToY(chart.snapPoint.y, chartHeight, chart.view, chart.options.scaleType);
        drawPriceAxisLabel(ctx, chart.snapPoint.y, y, chartWidth, chartHeight, chart, previewAlarm(chart));
    }
}

// Direction is shown while previewing, so you know which alarm you are about to
// place before you commit to it rather than checking afterwards.
function previewAlarm(chart) {
    if (!chart.isDrawingAlarm || !chart.snapPoint) return null;
    return {
        id: 'preview',
        direction: chart.getAlarmDirectionForPrice(chart.snapPoint.y),
        state: 'armed',
    };
}

export function renderDrawingFeedback(ctx, chart, width, height, candleWidth, spacing) {
    if (!chart.snapPoint || (!chart.isDrawingLine && !chart.isDrawingInfiniteLine && !chart.isDrawingHorizontalLine && !chart.isDrawingVerticalLine && !chart.isDrawingFibonacci && !chart.isDrawingMeasure && !chart.drawingShape && !chart.isDrawingAlarm)) return;

    const chartHeight = height - TIME_AXIS_HEIGHT;
    const chartWidth = width - AXIS_MARGIN;
    const slotWidth = candleWidth + spacing;
    ctx.chartOptions = chart.options;
    const snapX = getDrawingPointX(chart, chart.snapPoint, candleWidth, spacing) * slotWidth + chart.view.offsetX;
    const snapY = priceToY(chart.snapPoint.y, chartHeight, chart.view, chart.options.scaleType);
    if (!Number.isFinite(snapX) || !Number.isFinite(snapY)) return;

    ctx.save();
    ctx.strokeStyle = '#2962ff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1.5;

    if (chart.lineStartPoint) {
        const previewLine = chart.isDrawingFibonacci
            ? {
                type: 'fibonacci',
                scaleType: chart.options.scaleType,
                point1: chart.lineStartPoint,
                point2: { ...chart.snapPoint },
            }
            : chart.drawingShape
            ? {
                type: chart.drawingShape,
                scaleType: chart.options.scaleType,
                color: '#2962ff',
                width: 2,
                point1: chart.lineStartPoint,
                point2: { ...chart.snapPoint },
            }
            : chart.isDrawingMeasure
            ? {
                type: 'measure',
                scaleType: chart.options.scaleType,
                point1: chart.lineStartPoint,
                point2: { ...chart.snapPoint },
            }
            : chart.isDrawingLine
            ? {
                type: 'finite',
                scaleType: chart.options.scaleType,
                start: chart.lineStartPoint,
                end: { ...chart.snapPoint },
            }
            : {
                type: 'infinite',
                scaleType: chart.options.scaleType,
                point1: chart.lineStartPoint,
                point2: { ...chart.snapPoint },
            };
        if (chart.isDrawingFibonacci) {
            renderFibonacci(ctx, previewLine, true, chart, chartWidth, chartHeight, slotWidth);
        } else if (chart.isDrawingMeasure) {
            renderMeasure(ctx, previewLine, true, chart, chartWidth, chartHeight, slotWidth);
        } else if (chart.drawingShape) {
            renderShape(ctx, previewLine, false, chart, chartHeight, slotWidth);
        }

        const points = (chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape) ? [] : getLinePoints(chart, previewLine, width, chartHeight, candleWidth, spacing, 64);
        if (points.length >= 2) {
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            points.forEach((point, index) => {
                if (index === 0) ctx.moveTo(point.x, point.y);
                else ctx.lineTo(point.x, point.y);
            });
            ctx.stroke();
            ctx.setLineDash([]);
        }

        const startX = getDrawingPointX(chart, chart.lineStartPoint, candleWidth, spacing) * slotWidth + chart.view.offsetX;
        const startY = priceToY(chart.lineStartPoint.y, chartHeight, chart.view, chart.options.scaleType);
        if (startX >= 0 && startX <= chartWidth && startY >= 0 && startY <= chartHeight) {
            ctx.beginPath();
            ctx.arc(startX, startY, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            drawStepBadge(ctx, startX, startY, '1');
        }
        if (snapX >= 0 && snapX <= chartWidth && snapY >= 0 && snapY <= chartHeight) {
            drawStepBadge(ctx, snapX, snapY, '2');
            drawTinyStatusLabel(ctx, snapX, snapY, 'Set second point', chartWidth, chartHeight);
        }
    } else if (!(chart.isDrawingHorizontalLine || chart.isDrawingVerticalLine || chart.isDrawingAlarm)) {
        drawTinyStatusLabel(ctx, snapX, snapY, 'Set first point', chartWidth, chartHeight);
    }

    if (chart.isDrawingHorizontalLine || chart.isDrawingVerticalLine || chart.isDrawingAlarm) {
        const alarm = previewAlarm(chart);
        ctx.setLineDash([4, 4]);
        renderAxisLine(ctx, {
            type: chart.isDrawingVerticalLine ? 'vertical' : 'horizontal',
            scaleType: chart.options.scaleType,
            point1: { ...chart.snapPoint },
            color: alarm ? ALARM_COLOR : '#2962ff',
            width: 2,
            style: alarm ? 'dashed' : 'solid',
            alarm,
        }, true, chart, chartWidth, chartHeight, slotWidth);
        ctx.setLineDash([]);
        const status = alarm
            ? `Set alarm ${alarm.direction === 'above' ? '\u2191' : '\u2193'}`
            : chart.isDrawingHorizontalLine ? 'Place horizontal line' : 'Place vertical line';
        drawTinyStatusLabel(ctx, snapX, snapY, status, chartWidth, chartHeight);
    }

    if (snapX >= 0 && snapX <= chartWidth && snapY >= 0 && snapY <= chartHeight) {
        const radius = chart.snapPoint.source === 'ohlc' ? 5 : 4;
        if (chart.snapPoint.source === 'ohlc') {
            ctx.save();
            ctx.strokeStyle = 'rgba(41, 98, 255, 0.24)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 4]);
            ctx.beginPath();
            ctx.moveTo(Math.round(snapX) + 0.5, Math.max(0, snapY - 28));
            ctx.lineTo(Math.round(snapX) + 0.5, Math.min(chartHeight, snapY + 28));
            ctx.moveTo(Math.max(0, snapX - 28), Math.round(snapY) + 0.5);
            ctx.lineTo(Math.min(chartWidth, snapX + 28), Math.round(snapY) + 0.5);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
        }

        ctx.beginPath();
        ctx.arc(snapX, snapY, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (chart.snapPoint.source === 'ohlc') {
            ctx.beginPath();
            ctx.arc(snapX, snapY, radius + 3, 0, Math.PI * 2);
            ctx.globalAlpha = 0.18;
            ctx.fillStyle = '#2962ff';
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const label = 'OHLC';
            const labelWidth = ctx.measureText(label).width + 12;
            const labelX = Math.max(4, Math.min(chartWidth - labelWidth - 4, snapX + 10));
            const labelY = Math.max(4, Math.min(chartHeight - 22, snapY - 30));
            ctx.fillStyle = 'rgba(41, 98, 255, 0.92)';
            ctx.beginPath();
            ctx.roundRect(labelX, labelY, labelWidth, 20, 4);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillText(label, labelX + labelWidth / 2, labelY + 10);
        }
    }

    ctx.restore();
}
