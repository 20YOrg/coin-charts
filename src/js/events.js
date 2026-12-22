import { openMAModal } from './modal.js';
import { getShapeCorners, getSelectedLines } from './rendering.js';
import { getLinePoints, getDrawingPointX, distanceToLineSegment, priceToY, yToPrice, toIntervalKey, parseIntervalSpec, isSubDailySpec, AXIS_MARGIN, TIME_AXIS_HEIGHT, normalizeDrawing, SHAPE_TYPES, createAlarmId, ALARM_DIRECTIONS, ALARM_STATES } from './utils.js';

// How far a finger may wander, in px, and still count as a tap.
const TOUCH_TAP_SLOP = 9;

const ALARM_LINE_COLOR = '#f59e0b';

// Amber + dashed is written onto the line at creation time rather than forced at
// render time, so a user who later recolours it keeps their choice.
//
// `overrides` is how a host restores an alarm it already knows about. Anything it
// supplies wins over the values derived from the drop point.
function buildAlarmLine(chart, point, overrides = {}) {
    return {
        color: ALARM_LINE_COLOR,
        style: 'dashed',
        alarm: {
            // The host restores by the server's id; minting a new one here would leave
            // the two sides pointing at different alarms forever.
            id: typeof overrides.id === 'string' && overrides.id ? overrides.id : createAlarmId(),
            // A stored direction is authoritative. Re-deriving it is only right while
            // the user is placing the line: by the time an alarm is restored the price
            // has moved, and "rises to 100" would silently become "falls to 100".
            direction: ALARM_DIRECTIONS.includes(overrides.direction)
                ? overrides.direction
                : chart.getAlarmDirectionForPrice(point?.y),
            state: ALARM_STATES.includes(overrides.state) ? overrides.state : 'armed',
            important: Boolean(overrides.important),
        },
    };
}

// The one place an alarm line is shaped, so a restored line is indistinguishable
// from a hand-drawn one: same styling, same alarm structure, same everything.
export function createAlarmDrawing(chart, point, overrides = {}) {
    return {
        type: 'horizontal',
        scaleType: chart.options.scaleType,
        width: 2,
        text: '',
        textColor: chart.options.axisColor,
        textBold: false,
        textSize: 12,
        locked: false,
        point1: { x: point.x, y: point.y },
        ...buildAlarmLine(chart, point, overrides),
    };
}

function normalizeWheelDelta(delta) {
    return Math.sign(delta) * Math.min(160, Math.abs(delta));
}

function getLineHitRadius(chart) {
    return Math.max(7, Math.min(12, chart.getSlotWidth() * 0.45));
}

function getLineHandleRadius(chart) {
    const isTouch = window.matchMedia?.('(pointer: coarse)')?.matches;
    if (isTouch) return 26;
    return Math.max(5, Math.min(7, chart.getSlotWidth() * 0.35));
}

function stopInertia(chart) {
    if (chart.inertiaFrame) {
        cancelAnimationFrame(chart.inertiaFrame);
        chart.inertiaFrame = null;
    }
    chart.dragVelocityX = 0;
    chart.dragVelocityY = 0;
}

function startPanInertia(chart, chartHeight) {
    const minVelocity = 0.04;
    const maxVelocity = 1.1;
    let velocityX = Math.sign(chart.dragVelocityX) * Math.min(maxVelocity, Math.abs(chart.dragVelocityX));
    let velocityY = Math.sign(chart.dragVelocityY) * Math.min(maxVelocity, Math.abs(chart.dragVelocityY));
    let lastTime = performance.now();

    if (Math.hypot(velocityX, velocityY) < minVelocity) return;

    const step = (now) => {
        const dt = Math.min(32, now - lastTime);
        lastTime = now;
        chart.view.offsetX += velocityX * dt;
        chart.panPriceByPixels(velocityY * dt, chartHeight);
        chart.clearTimeRange();
        chart.requestRender();

        const decay = Math.pow(0.92, dt / 16);
        velocityX *= decay;
        velocityY *= decay;

        if (Math.hypot(velocityX, velocityY) < minVelocity) {
            chart.inertiaFrame = null;
            return;
        }

        chart.inertiaFrame = requestAnimationFrame(step);
    };

    chart.inertiaFrame = requestAnimationFrame(step);
}

function getSnappedDrawingPoint(chart, mouseX, mouseY, chartHeight) {
    const slotWidth = chart.getSlotWidth();
    const candleWidth = chart.getCandleWidth();
    const rawIndex = (mouseX - chart.view.offsetX - candleWidth / 2) / slotWidth;
    const candleIndex = Math.round(rawIndex);
    const x = candleIndex + candleWidth / 2 / slotWidth;
    const date = chart.getDateForIndex?.(candleIndex);
    let price = yToPrice(mouseY, chartHeight, chart.view, chart.options.scaleType);
    let source = 'time';

    const candle = chart.dataManager.data[candleIndex];
    if (candle) {
        const snapCandidates = [candle.open, candle.high, candle.low, candle.close];
        let closestPrice = price;
        let closestDistance = Infinity;
        snapCandidates.forEach((candidate) => {
            const candidateY = priceToY(candidate, chartHeight, chart.view, chart.options.scaleType);
            const distance = Math.abs(candidateY - mouseY);
            if (distance < closestDistance) {
                closestDistance = distance;
                closestPrice = candidate;
            }
        });

        if (closestDistance <= 10) {
            price = closestPrice;
            source = 'ohlc';
        }
    }

    return { x, y: price, time: date ? toIntervalKey(date, chart.getIntervalSpec()) : undefined, source };
}

// A shape stores two opposite corners. The other two are handles as well: each
// takes its date from one stored point and its price from the other.
const SHAPE_CROSS_CORNERS = {
    corner12: ['point1', 'point2'],
    corner21: ['point2', 'point1'],
};

// Moves one handle of a drawing to `point`. Returns false if the line has no such handle.
function setDrawingHandlePoint(line, key, point) {
    const cross = SHAPE_CROSS_CORNERS[key];
    if (cross) {
        const [xKey, yKey] = cross;
        if (!line[xKey] || !line[yKey]) return false;
        line[xKey] = { ...line[xKey], x: point.x };
        if (point.time) line[xKey].time = point.time;
        else delete line[xKey].time;
        line[yKey] = { ...line[yKey], y: point.y };
        return true;
    }
    if (!line[key]) return false;
    line[key] = { x: point.x, y: point.y };
    if (point.time) line[key].time = point.time;
    return true;
}

function getLineHandles(chart, line, chartHeight) {
    const slotWidth = chart.getSlotWidth();
    if (SHAPE_TYPES.includes(line.type)) {
        const corners = getShapeCorners(chart, line, chartHeight, slotWidth);
        if (!corners) return [];
        const { x1, y1, x2, y2 } = corners;
        return [
            { key: 'point1', x: x1, y: y1 },
            { key: 'point2', x: x2, y: y2 },
            { key: 'corner12', x: x1, y: y2 },
            { key: 'corner21', x: x2, y: y1 },
        ];
    }
    const handles = (line.type === 'fibonacci' || line.type === 'measure')
        ? [
            { key: 'point1', point: line.point1 },
            { key: 'point2', point: line.point2 },
        ]
        : (line.type === 'horizontal' || line.type === 'vertical')
        ? [
            { key: 'point1', point: line.point1 },
        ]
        : line.type === 'finite'
        ? [
            { key: 'start', point: line.start },
            { key: 'end', point: line.end },
        ]
        : [
            { key: 'point1', point: line.point1 },
            { key: 'point2', point: line.point2 },
        ];

    return handles
        .filter(({ point }) => point)
        .map(({ key, point }) => ({
            key,
            x: getDrawingPointX(chart, point) * slotWidth + chart.view.offsetX,
            y: priceToY(point.y, chartHeight, chart.view, chart.options.scaleType),
        }));
}

function findLineHandleAt(chart, mouseX, mouseY, chartHeight) {
    if (chart.linesLocked) return null;
    const radius = getLineHandleRadius(chart);
    let best = null;
    let bestDistance = Infinity;

    const selectedFirst = chart.selectedLineIndex >= 0
        ? [chart.selectedLineIndex, ...chart.lines.map((_, index) => index).filter(index => index !== chart.selectedLineIndex)]
        : chart.lines.map((_, index) => index);

    selectedFirst.forEach((lineIndex) => {
        const line = chart.lines[lineIndex];
        if (chart.isLineHidden(line)) return;
        getLineHandles(chart, line, chartHeight).forEach((handle) => {
            const distance = Math.hypot(mouseX - handle.x, mouseY - handle.y);
            if (distance < radius && distance < bestDistance) {
                best = { lineIndex, key: handle.key };
                bestDistance = distance;
            }
        });
    });

    return best;
}

function selectedLine(chart) {
    return chart.selectedLineIndex >= 0 ? chart.lines[chart.selectedLineIndex] : null;
}

function cloneDrawingList(lines) {
    return lines.map(cloneDrawing).filter(Boolean);
}

function captureDrawingState(chart) {
    return {
        lines: cloneDrawingList(chart.lines),
        selectedLineIndex: chart.selectedLineIndex,
    };
}

function serializeDrawingState(state) {
    return JSON.stringify(state.lines);
}

function updateUndoButton(chart) {
    const undoButton = document.getElementById('tool-undo');
    if (undoButton) undoButton.disabled = !(chart.drawingHistory && chart.drawingHistory.length);
}

function pushDrawingHistory(chart, state = captureDrawingState(chart)) {
    const current = captureDrawingState(chart);
    if (serializeDrawingState(state) === serializeDrawingState(current)) return;
    chart.drawingHistory.push(state);
    if (chart.drawingHistory.length > 80) chart.drawingHistory.shift();
    updateUndoButton(chart);
}

// Detached copies: undo replaces every line object, so holding live references here
// would leave nothing to report a deletion with.
function snapshotAlarms(chart) {
    const alarms = new Map();
    chart.lines.forEach((line) => {
        if (!line?.alarm?.id) return;
        alarms.set(line.alarm.id, { alarm: { ...line.alarm }, point1: { y: line.point1?.y } });
    });
    return alarms;
}

// Reuses the existing create/move/update/delete vocabulary so a host that already
// handles those needs no new code path for undo.
function emitAlarmDiff(chart, before, after) {
    before.forEach((entry, id) => {
        if (!after.has(id)) chart.emitAlarmChange('delete', entry);
    });
    after.forEach((entry, id) => {
        const previous = before.get(id);
        if (!previous) {
            chart.emitAlarmChange('create', entry);
            return;
        }
        if (previous.point1.y !== entry.point1.y) {
            chart.emitAlarmChange('move', entry);
        } else if (previous.alarm.direction !== entry.alarm.direction
            || previous.alarm.state !== entry.alarm.state
            || previous.alarm.important !== entry.alarm.important) {
            chart.emitAlarmChange('update', entry);
        }
    });
}

function undoDrawingChange(chart) {
    const previous = chart.drawingHistory?.pop();
    if (!previous) return false;
    const alarmsBefore = snapshotAlarms(chart);
    chart.lines.length = 0;
    previous.lines.forEach((line) => {
        const drawing = cloneDrawing(line);
        if (drawing) chart.lines.push(drawing);
    });
    chart.selectedLineIndex = chart.linesLocked ? -1 : Math.min(previous.selectedLineIndex, chart.lines.length - 1);
    chart.hoveredLineIndex = -1;
    chart.activeLineHandle = null;
    chart.isMovingLine = false;
    chart.lineStartPoint = null;
    chart.snapPoint = null;
    syncLineToolbar(chart);
    updateUndoButton(chart);
    chart.render();
    emitAlarmDiff(chart, alarmsBefore, snapshotAlarms(chart));
    return true;
}

function beginDrawingDragHistory(chart) {
    chart.drawingDragSnapshot = captureDrawingState(chart);
    chart.drawingDragChanged = false;
}

function markDrawingDragChanged(chart) {
    chart.drawingDragChanged = true;
}

function finishDrawingDragHistory(chart) {
    if (chart.drawingDragSnapshot && chart.drawingDragChanged) {
        pushDrawingHistory(chart, chart.drawingDragSnapshot);
        // Once per drag, not once per frame.
        getSelectedLines(chart).forEach((dragged) => {
            if (dragged.alarm) chart.emitAlarmChange('move', dragged);
        });
    }
    chart.drawingDragSnapshot = null;
    chart.drawingDragChanged = false;
    chart.movingLineSnapshots = null;
}

function syncLineToolbar(chart) {
    const toolbar = document.getElementById('line-toolbar');
    if (!toolbar) return;
    // Locked drawings can be picked out but not edited, so no edit bar for them.
    const line = chart.linesLocked ? null : selectedLine(chart);
    const canPaste = !!chart.copiedDrawing;
    toolbar.hidden = !line && !canPaste;
    toolbar.classList.toggle('paste-only-mode', !line && canPaste);
    const pasteButton = document.getElementById('line-paste');
    if (pasteButton) pasteButton.disabled = !canPaste;
    const morePasteButton = document.getElementById('line-more-paste');
    if (morePasteButton) morePasteButton.disabled = !canPaste;
    if (!line) return;

    document.getElementById('line-color').value = line.color || '#2962ff';
    document.getElementById('line-text-color').value = line.textColor || chart.options.axisColor;
    document.getElementById('line-color-swatch')?.style.setProperty('background', line.color || '#2962ff');
    document.getElementById('line-text-color-swatch')?.style.setProperty('background', line.textColor || chart.options.axisColor);
    document.getElementById('line-width-label')?.replaceChildren(document.createTextNode(`${line.width || 2}px`));
    document.querySelectorAll('#line-width-menu button').forEach((button) => {
        button.classList.toggle('active', Number.parseInt(button.dataset.value, 10) === (line.width || 2));
    });
    document.getElementById('line-text-size-label')?.replaceChildren(document.createTextNode(String(line.textSize || 12)));
    document.querySelectorAll('#line-text-size-menu button').forEach((button) => {
        button.classList.toggle('active', Number.parseInt(button.dataset.value, 10) === (line.textSize || 12));
    });
    document.getElementById('line-style-button')?.setAttribute('data-style', line.style || 'solid');
    document.querySelectorAll('#line-style-menu button').forEach((button) => {
        button.classList.toggle('active', button.dataset.style === (line.style || 'solid'));
    });
    document.getElementById('line-text-bold')?.classList.toggle('active', !!line.textBold);
    document.getElementById('line-lock')?.classList.toggle('active', !!line.locked);
    document.getElementById('line-more-lock')?.classList.toggle('active', !!line.locked);
    syncAlarmControls(line);
}

function syncAlarmControls(line) {
    const alarm = line?.alarm || null;
    document.querySelectorAll('#line-toolbar .alarm-control').forEach((element) => {
        element.hidden = !alarm;
    });
    if (!alarm) return;

    const isUp = alarm.direction === 'above';
    const directionButton = document.getElementById('line-alarm-direction');
    if (directionButton) {
        directionButton.title = isUp ? 'Alarm when price rises to this level' : 'Alarm when price falls to this level';
        directionButton.setAttribute('aria-label', directionButton.title);
    }
    document.getElementById('line-alarm-direction-icon')
        ?.replaceChildren(document.createTextNode(isUp ? '\u2191' : '\u2193'));

    document.getElementById('line-alarm-important')?.classList.toggle('active', !!alarm.important);

    const pauseButton = document.getElementById('line-alarm-pause');
    if (pauseButton) {
        const isPaused = alarm.state === 'paused';
        pauseButton.classList.toggle('active', isPaused);
        pauseButton.title = isPaused ? 'Resume alarm' : 'Pause alarm';
        pauseButton.setAttribute('aria-label', pauseButton.title);
    }
}

// Style changes from the toolbar go to every selected drawing; an alarm belongs
// to the one line it is on, so that passes primaryOnly.
function mutateSelectedLine(chart, updater, { primaryOnly = false } = {}) {
    const line = selectedLine(chart);
    if (!line || chart.linesLocked) return;
    const before = captureDrawingState(chart);
    (primaryOnly ? [line] : getSelectedLines(chart)).forEach(target => updater(target));
    pushDrawingHistory(chart, before);
    syncLineToolbar(chart);
    chart.render();
}

function mutateSelectedAlarm(chart, updater) {
    const line = selectedLine(chart);
    if (!line?.alarm || chart.linesLocked) return;
    mutateSelectedLine(chart, target => updater(target.alarm, target), { primaryOnly: true });
    chart.emitAlarmChange('update', line);
}

function toggleInSelection(chart, index) {
    const line = chart.lines[index];
    if (!line) return;
    const selected = getSelectedLines(chart);
    const next = selected.includes(line)
        ? selected.filter(item => item !== line)
        : [...selected, line];
    chart.selectedLineIndex = next.length ? chart.lines.indexOf(next[0]) : -1;
    chart.multiSelection = next.length > 1 ? { primary: next[0], extras: next.slice(1) } : null;
}

function deleteSelectedLine(chart) {
    if (chart.selectedLineIndex === -1 || chart.linesLocked) return;
    const before = captureDrawingState(chart);
    const doomed = getSelectedLines(chart);
    // Spliced in place: the host holds on to this array.
    doomed.forEach((removed) => {
        const index = chart.lines.indexOf(removed);
        if (index === -1) return;
        chart.lines.splice(index, 1);
        if (removed.alarm) chart.emitAlarmChange('delete', removed);
    });
    chart.multiSelection = null;
    pushDrawingHistory(chart, before);
    chart.selectedLineIndex = -1;
    chart.activeLineHandle = null;
    syncLineToolbar(chart);
    chart.render();
}

function cloneDrawing(line) {
    if (!line) return null;
    try {
        return normalizeDrawing(JSON.parse(JSON.stringify(line)));
    } catch {
        return null;
    }
}

function isEditableTarget(target) {
    if (!target) return false;
    const tagName = target.tagName?.toLowerCase();
    return tagName === 'input'
        || tagName === 'textarea'
        || tagName === 'select'
        || target.isContentEditable;
}

function getLineTextPlacement(chart, line, width, chartHeight, text = '') {
    if (!line || (!line.start && !line.point1)) return null;
    if (line.type === 'fibonacci' || line.type === 'measure') return null;
    const label = text || line.text || '+ Add text';
    const textSize = line.textSize || 12;

    if (SHAPE_TYPES.includes(line.type)) {
        const corners = getShapeCorners(chart, line, chartHeight, chart.getSlotWidth());
        if (!corners) return null;
        return {
            x: (corners.x1 + corners.x2) / 2 + (line.textOffsetX || 0),
            y: (corners.y1 + corners.y2) / 2 + textSize / 2 + (line.textOffsetY || 0),
            angle: 0,
            width: Math.max(56, label.length * textSize * 0.58),
            height: textSize + 6,
        };
    }

    if (line.type === 'horizontal') {
        const y = priceToY(line.point1.y, chartHeight, chart.view, chart.options.scaleType);
        if (!Number.isFinite(y)) return null;
        const x = Math.max(64, Math.min(width - AXIS_MARGIN - 64, getDrawingPointX(chart, line.point1) * chart.getSlotWidth() + chart.view.offsetX));
        return {
            x: x + (line.textOffsetX || 0),
            y: y - Math.max(8, textSize * 0.65) + (line.textOffsetY || 0),
            angle: 0,
            width: Math.max(56, label.length * textSize * 0.58),
            height: textSize + 6,
        };
    }

    if (line.type === 'vertical') {
        const x = getDrawingPointX(chart, line.point1) * chart.getSlotWidth() + chart.view.offsetX;
        if (!Number.isFinite(x)) return null;
        const y = Math.max(64, Math.min(chartHeight - 64, priceToY(line.point1.y, chartHeight, chart.view, chart.options.scaleType)));
        return {
            x: x + (line.textOffsetX || 0),
            y: y + (line.textOffsetY || 0),
            angle: -Math.PI / 2,
            width: Math.max(56, label.length * textSize * 0.58),
            height: textSize + 6,
        };
    }

    const candleWidth = chart.getCandleWidth();
    const spacing = chart.getBarSpacing();
    const points = getLinePoints(chart, line, width, chartHeight, candleWidth, spacing, 50);
    if (!points || points.length < 2) return null;

    const midIndex = Math.floor(points.length / 2);
    const midPoint = points[midIndex];
    const prevPoint = points[Math.max(0, midIndex - 1)];
    const nextPoint = points[Math.min(points.length - 1, midIndex + 1)];
    let angle = Math.atan2(nextPoint.y - prevPoint.y, nextPoint.x - prevPoint.x);
    if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;

    return {
        x: midPoint.x + (line.textOffsetX || 0),
        y: midPoint.y - Math.max(8, textSize * 0.65) + (line.textOffsetY || 0),
        angle,
        width: Math.max(56, label.length * textSize * 0.58),
        height: textSize + 6,
    };
}

function pointInRotatedLabel(mouseX, mouseY, placement) {
    if (!placement) return false;
    const dx = mouseX - placement.x;
    const dy = mouseY - placement.y;
    const cos = Math.cos(-placement.angle);
    const sin = Math.sin(-placement.angle);
    const localX = dx * cos - dy * sin;
    const localY = dx * sin + dy * cos;
    return Math.abs(localX) <= placement.width / 2 + 8 && localY <= 4 && localY >= -placement.height - 8;
}

function findLineTextAt(chart, mouseX, mouseY, width, chartHeight) {
    if (chart.linesLocked) return null;
    let best = null;
    chart.lines.forEach((line, lineIndex) => {
        const canAddText = lineIndex === chart.hoveredLineIndex;
        if (!line || (!line.text && !canAddText)) return;
        const placement = getLineTextPlacement(chart, line, width, chartHeight);
        if (pointInRotatedLabel(mouseX, mouseY, placement)) {
            best = { lineIndex, placement };
        }
    });
    return best;
}

// Interval picker: a button that reads like TradingView's (D, W, M for one day,
// week or month, otherwise the number and unit: 9D, 4h, 30m) and opens a menu
// grouped by unit, with a row at the top for a custom interval.
const BASE_INTERVALS = ['1D', '3D', '1W', '1M', '3M', '6M'];
const INTERVAL_UNIT_NAMES = { m: 'minute', h: 'hour', D: 'day', W: 'week', M: 'month' };
const INTERVAL_GROUPS = [['m', 'Minutes'], ['h', 'Hours'], ['D', 'Days'], ['W', 'Weeks'], ['M', 'Months']];

function parseIntervalLabel(interval) {
    const match = /^(\d+)([mhDWM])$/.exec(interval || '');
    return match ? { amount: Number(match[1]), unit: match[2] } : null;
}

export function shortIntervalLabel(interval) {
    const spec = parseIntervalLabel(interval);
    if (!spec) return interval || '';
    return spec.amount === 1 && 'DWM'.includes(spec.unit) ? spec.unit : `${spec.amount}${spec.unit}`;
}

export function longIntervalLabel(interval) {
    const spec = parseIntervalLabel(interval);
    if (!spec) return interval;
    return `${spec.amount} ${INTERVAL_UNIT_NAMES[spec.unit]}${spec.amount === 1 ? '' : 's'}`;
}

function setupIntervalPicker(chart) {
    const button = document.getElementById('interval-button');
    const menu = document.getElementById('interval-menu');
    if (!button || !menu) {
        console.error('interval-button element not found');
        return;
    }

    // Sub-daily intervals cannot be derived from the loaded series, so they are
    // only offered when the host declares it can fetch them.
    const subDaily = typeof chart.options.onIntervalRequest === 'function'
        ? (chart.options.intervals || []).filter(interval => isSubDailySpec(parseIntervalSpec(interval)))
        : [];
    const intervals = [...new Set([...subDaily, ...BASE_INTERVALS])];
    const units = [
        ...(subDaily.length ? [['m', 'minutes'], ['h', 'hours']] : []),
        ['D', 'days'], ['W', 'weeks'], ['M', 'months'],
    ];
    let customAmount = 9;
    let customUnit = 'D';

    const current = () => chart.dataManager.interval;
    const syncButton = () => { button.textContent = shortIntervalLabel(current()); };
    // A host that changes the interval some other way can bring the label along.
    chart.syncIntervalButton = syncButton;

    const close = () => {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
    };

    const render = () => {
        const active = current();
        const rows = ['<button type="button" class="interval-add" data-action="custom">'
            + '<span aria-hidden="true">+</span> Add custom interval…</button>'];
        const unitOptions = units
            .map(([value, label]) => `<option value="${value}"${value === customUnit ? ' selected' : ''}>${label}</option>`)
            .join('');
        rows.push(`<div id="interval-custom" hidden><input type="number" min="1" max="999" inputmode="numeric" value="${customAmount}" aria-label="Amount">`
            + `<select aria-label="Unit">${unitOptions}</select><button type="button" data-action="apply">Set</button></div>`);
        for (const [unit, title] of INTERVAL_GROUPS) {
            const inGroup = intervals.filter(value => parseIntervalLabel(value)?.unit === unit)
                .sort((a, b) => parseIntervalLabel(a).amount - parseIntervalLabel(b).amount);
            if (!inGroup.length) continue;
            rows.push(`<div class="interval-group">${title}</div>`);
            for (const value of inGroup) {
                rows.push(`<button type="button" role="menuitemradio" aria-checked="${value === active}"`
                    + ` class="${value === active ? 'active' : ''}" data-interval="${value}">${longIntervalLabel(value)}</button>`);
            }
        }
        menu.innerHTML = rows.join('');
    };

    const open = () => {
        render();
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        // Under the button's left edge, nudged left if it would run off screen.
        const rect = button.getBoundingClientRect();
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8));
        menu.style.left = `${left}px`;
        menu.style.top = `${rect.bottom + 4}px`;
    };

    // Only adopt an interval once it actually applied: a sub-daily value the host
    // cannot fetch and aggregation cannot derive (9m against 30m data) would
    // otherwise leave the button claiming something the chart is not showing.
    const apply = async (interval) => {
        close();
        if (interval === current()) return;
        const applied = await chart.requestInterval(interval);
        if (applied && !intervals.includes(interval)) intervals.push(interval);
        syncButton();
    };

    const applyCustom = () => {
        const form = document.getElementById('interval-custom');
        const amount = Number.parseInt(form?.querySelector('input')?.value, 10);
        if (!Number.isFinite(amount) || amount < 1) return;
        customAmount = amount;
        customUnit = form.querySelector('select').value;
        apply(`${amount}${customUnit}`);
    };

    button.addEventListener('click', () => (menu.hidden ? open() : close()));
    menu.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target) return;
        if (target.dataset.action === 'custom') {
            const form = document.getElementById('interval-custom');
            form.hidden = false;
            target.hidden = true;
            const input = form.querySelector('input');
            input.focus();
            input.select();
            return;
        }
        if (target.dataset.action === 'apply') {
            applyCustom();
            return;
        }
        if (target.dataset.interval) apply(target.dataset.interval);
    });
    menu.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.closest('#interval-custom')) applyCustom();
    });
    document.addEventListener('pointerdown', (event) => {
        if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !menu.hidden) {
            close();
            button.focus();
        }
    });
    window.addEventListener('resize', close);
    syncButton();
}

export function initEvents(chart) {
    const { canvas, options, view, dataManager, lines } = chart;
    const lineTextEditor = document.getElementById('line-text-editor');
    const drawingColors = ['#2962ff', '#089981', '#f23645', '#ff9800', '#ab47bc', '#131722', '#787b86', '#26c6da', '#00c853', '#ff5252', '#ffffff', '#000000'];
    updateUndoButton(chart);

    function isCompactViewport() {
        return window.matchMedia?.('(max-width: 720px)')?.matches;
    }

    function isLineTextEditing() {
        return lineTextEditor && !lineTextEditor.hidden;
    }

    function updateAppHeight() {
        document.documentElement.style.setProperty('--app-height', `${window.innerHeight}px`);
    }

    updateAppHeight();

    function closeLineTextEditor(commit = true) {
        if (!lineTextEditor || lineTextEditor.hidden) return;
        const lineIndex = Number.parseInt(lineTextEditor.dataset.lineIndex || '-1', 10);
        const line = lines[lineIndex];
        if (commit && line) {
            line.text = lineTextEditor.value.trim();
            if (chart.lineTextEditSnapshot) pushDrawingHistory(chart, chart.lineTextEditSnapshot);
        } else if (!commit && chart.lineTextEditSnapshot) {
            lines.length = 0;
            chart.lineTextEditSnapshot.lines.forEach(savedLine => lines.push(cloneDrawing(savedLine)));
            chart.selectedLineIndex = chart.lineTextEditSnapshot.selectedLineIndex;
        }
        lineTextEditor.hidden = true;
        if (chart.lineTextCaretTimer) {
            clearInterval(chart.lineTextCaretTimer);
            chart.lineTextCaretTimer = null;
        }
        lineTextEditor.classList.remove('mobile-line-text-editor');
        lineTextEditor.style.position = '';
        lineTextEditor.style.left = '';
        lineTextEditor.style.right = '';
        lineTextEditor.style.top = '';
        lineTextEditor.style.bottom = '';
        lineTextEditor.style.width = '';
        lineTextEditor.style.height = '';
        lineTextEditor.style.padding = '';
        lineTextEditor.style.background = '';
        lineTextEditor.style.border = '';
        lineTextEditor.style.borderRadius = '';
        lineTextEditor.style.boxShadow = '';
        lineTextEditor.style.color = '';
        lineTextEditor.style.caretColor = '';
        lineTextEditor.style.opacity = '';
        chart.editingLineTextIndex = -1;
        chart.lineTextEditSnapshot = null;
        delete lineTextEditor.dataset.lineIndex;
        syncLineToolbar(chart);
        chart.resize();
    }

    function openLineTextEditor(lineIndex) {
        if (!lineTextEditor || lineIndex < 0 || !lines[lineIndex]) return;
        const width = canvas.offsetWidth;
        const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;
        const placement = getLineTextPlacement(chart, lines[lineIndex], width, chartHeight);
        if (!placement) return;

        chart.selectedLineIndex = lineIndex;
        chart.editingLineTextIndex = lineIndex;
        chart.lineTextEditSnapshot = captureDrawingState(chart);
        syncLineToolbar(chart);

        const textSize = lines[lineIndex].textSize || 12;
        const isCompactTouch = isCompactViewport();
        const editorFontSize = isCompactTouch ? Math.max(16, textSize) : textSize;
        const editorWidth = Math.max(36, Math.min(240, placement.width + 22));
        const editorHeight = Math.max(textSize, editorFontSize) + 8;
        const left = Math.max(4, Math.min(width - AXIS_MARGIN - editorWidth - 6, placement.x - editorWidth / 2));
        const top = Math.max(4, Math.min(chartHeight - editorHeight - 4, placement.y - editorHeight));
        lineTextEditor.dataset.lineIndex = String(lineIndex);
        lineTextEditor.value = lines[lineIndex].text || '';
        lineTextEditor.placeholder = '+ Add text';
        lineTextEditor.classList.toggle('mobile-line-text-editor', isCompactTouch);
        lineTextEditor.style.position = isCompactTouch ? 'fixed' : '';
        lineTextEditor.style.left = isCompactTouch ? '0' : `${Math.max(4, Math.min(width - AXIS_MARGIN - 8, placement.x))}px`;
        lineTextEditor.style.right = isCompactTouch ? '' : '';
        lineTextEditor.style.top = isCompactTouch ? '0' : `${Math.max(4, Math.min(chartHeight - 24, placement.y - 18))}px`;
        lineTextEditor.style.bottom = '';
        lineTextEditor.style.width = isCompactTouch ? '1px' : '1px';
        lineTextEditor.style.color = 'transparent';
        lineTextEditor.style.caretColor = 'transparent';
        lineTextEditor.style.fontWeight = lines[lineIndex].textBold ? '700' : '400';
        lineTextEditor.style.fontSize = `${editorFontSize}px`;
        lineTextEditor.style.height = isCompactTouch ? '1px' : '20px';
        lineTextEditor.style.padding = '';
        lineTextEditor.style.background = '';
        lineTextEditor.style.border = '';
        lineTextEditor.style.borderRadius = '';
        lineTextEditor.style.boxShadow = '';
        lineTextEditor.style.opacity = isCompactTouch ? '0.01' : '';
        lineTextEditor.style.lineHeight = `${Math.max(18, editorFontSize)}px`;
        lineTextEditor.style.transform = 'none';
        lineTextEditor.style.transformOrigin = 'left top';
        lineTextEditor.hidden = false;
        const scrollX = window.scrollX;
        const scrollY = window.scrollY;
        lineTextEditor.focus({ preventScroll: true });
        window.scrollTo(scrollX, scrollY);
        requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
        const caretIndex = lineTextEditor.value.length;
        lineTextEditor.setSelectionRange(caretIndex, caretIndex);
        if (chart.lineTextCaretTimer) clearInterval(chart.lineTextCaretTimer);
        chart.lineTextCaretTimer = setInterval(() => {
            if (!lineTextEditor || lineTextEditor.hidden) {
                clearInterval(chart.lineTextCaretTimer);
                chart.lineTextCaretTimer = null;
                return;
            }
            chart.requestRender();
        }, 260);
    }

    if (lineTextEditor) {
        lineTextEditor.addEventListener('input', () => {
            const lineIndex = Number.parseInt(lineTextEditor.dataset.lineIndex || '-1', 10);
            const line = lines[lineIndex];
            if (line) line.text = lineTextEditor.value;
            chart.render();
        });
        lineTextEditor.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                closeLineTextEditor(true);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeLineTextEditor(false);
            }
        });
        lineTextEditor.addEventListener('blur', () => closeLineTextEditor(true));
    }

    function closeLineMenus(except = null) {
        ['line-color-menu', 'line-text-color-menu', 'line-style-menu', 'line-width-menu', 'line-text-size-menu', 'line-more-menu'].forEach((id) => {
            const menu = document.getElementById(id);
            if (menu && menu !== except) menu.hidden = true;
        });
    }

    function isMobileToolbarLayout() {
        return window.matchMedia?.('(max-width: 720px), (pointer: coarse)')?.matches;
    }

    function positionToolbarMenu(menu, button) {
        if (!menu || !button || !isMobileToolbarLayout()) {
            menu?.style.removeProperty('left');
            menu?.style.removeProperty('top');
            return;
        }

        const buttonRect = button.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const menuWidth = menuRect.width || Number.parseFloat(getComputedStyle(menu).width) || 160;
        const menuHeight = menuRect.height || Number.parseFloat(getComputedStyle(menu).height) || 140;
        const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, buttonRect.left));
        const preferredTop = buttonRect.bottom + 6;
        const top = preferredTop + menuHeight > window.innerHeight - 8
            ? Math.max(8, buttonRect.top - menuHeight - 6)
            : preferredTop;

        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
    }

    function setupColorMenu({ buttonId, menuId, inputId, swatchId, field, fallback }) {
        const button = document.getElementById(buttonId);
        const menu = document.getElementById(menuId);
        const input = document.getElementById(inputId);
        const swatch = document.getElementById(swatchId);
        if (!button || !menu || !input || !swatch) return;
        let lastColorPointerTime = 0;
        let ignoreNextColorClick = false;

        function selectColor(color) {
            input.value = color;
            swatch.style.background = color;
            mutateSelectedLine(chart, line => { line[field] = color; });
            closeLineMenus();
        }

        function toggleMenu(e) {
            e.preventDefault();
            e.stopPropagation();
            const willOpen = menu.hidden;
            closeLineMenus(menu);
            menu.hidden = !willOpen;
            if (willOpen) positionToolbarMenu(menu, button);
            const currentColor = input.value || fallback;
            Array.from(menu.children).forEach((item) => {
                item.classList.toggle('active', item.title.toLowerCase() === currentColor.toLowerCase());
            });
        }

        menu.replaceChildren();
        drawingColors.forEach((color) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.title = color;
            item.style.setProperty('--color-value', color);
            item.addEventListener('pointerup', (e) => {
                e.preventDefault();
                e.stopPropagation();
                lastColorPointerTime = performance.now();
                selectColor(color);
            });
            item.addEventListener('click', (e) => {
                if (performance.now() - lastColorPointerTime < 500) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                e.stopPropagation();
                selectColor(color);
            });
            menu.appendChild(item);
        });

        button.addEventListener('pointerup', (e) => {
            lastColorPointerTime = performance.now();
            ignoreNextColorClick = true;
            toggleMenu(e);
        });
        button.addEventListener('click', (e) => {
            if (ignoreNextColorClick || e.pointerType || performance.now() - lastColorPointerTime < 500) {
                ignoreNextColorClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            toggleMenu(e);
        });
    }

    function setupLineStyleMenu() {
        const button = document.getElementById('line-style-button');
        const menu = document.getElementById('line-style-menu');
        if (!button || !menu) return;
        let lastStylePointerTime = 0;
        let ignoreNextStyleClick = false;

        function toggleStyleMenu(e) {
            e.preventDefault();
            e.stopPropagation();
            const willOpen = menu.hidden;
            closeLineMenus(menu);
            menu.hidden = !willOpen;
            if (willOpen) positionToolbarMenu(menu, button);
            const line = selectedLine(chart);
            const style = line?.style || 'solid';
            menu.querySelectorAll('button').forEach((item) => {
                item.classList.toggle('active', item.dataset.style === style);
            });
        }

        button.addEventListener('pointerup', (e) => {
            lastStylePointerTime = performance.now();
            ignoreNextStyleClick = true;
            toggleStyleMenu(e);
        });
        button.addEventListener('click', (e) => {
            if (ignoreNextStyleClick || e.pointerType || performance.now() - lastStylePointerTime < 500) {
                ignoreNextStyleClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            toggleStyleMenu(e);
        });

        menu.querySelectorAll('button').forEach((item) => {
            item.addEventListener('pointerup', (e) => {
                e.preventDefault();
                e.stopPropagation();
                lastStylePointerTime = performance.now();
                const style = item.dataset.style || 'solid';
                mutateSelectedLine(chart, line => { line.style = style; });
                closeLineMenus();
            });
            item.addEventListener('click', (e) => {
                if (performance.now() - lastStylePointerTime < 500) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                e.stopPropagation();
                const style = item.dataset.style || 'solid';
                mutateSelectedLine(chart, line => { line.style = style; });
                closeLineMenus();
            });
        });
    }

    function setupChoiceMenu({ buttonId, menuId, onSelect }) {
        const button = document.getElementById(buttonId);
        const menu = document.getElementById(menuId);
        if (!button || !menu) return;
        let lastChoicePointerTime = 0;
        let ignoreNextChoiceClick = false;

        function toggleChoiceMenu(e) {
            e.preventDefault();
            e.stopPropagation();
            const willOpen = menu.hidden;
            closeLineMenus(menu);
            menu.hidden = !willOpen;
            if (willOpen) positionToolbarMenu(menu, button);
            syncLineToolbar(chart);
        }

        button.addEventListener('pointerup', (e) => {
            lastChoicePointerTime = performance.now();
            ignoreNextChoiceClick = true;
            toggleChoiceMenu(e);
        });
        button.addEventListener('click', (e) => {
            if (ignoreNextChoiceClick || e.pointerType || performance.now() - lastChoicePointerTime < 500) {
                ignoreNextChoiceClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            toggleChoiceMenu(e);
        });

        menu.querySelectorAll('button').forEach((item) => {
            item.addEventListener('pointerup', (e) => {
                e.preventDefault();
                e.stopPropagation();
                lastChoicePointerTime = performance.now();
                const value = Number.parseInt(item.dataset.value, 10);
                if (Number.isFinite(value)) onSelect(value);
                closeLineMenus();
            });
            item.addEventListener('click', (e) => {
                if (performance.now() - lastChoicePointerTime < 500) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                e.stopPropagation();
                const value = Number.parseInt(item.dataset.value, 10);
                if (Number.isFinite(value)) onSelect(value);
                closeLineMenus();
            });
        });
    }

    function setupMoreMenu() {
        const button = document.getElementById('line-more-button');
        const menu = document.getElementById('line-more-menu');
        if (!button || !menu) return;
        let lastMorePointerTime = 0;
        let ignoreNextMoreClick = false;

        function toggleMoreMenu(e) {
            e.preventDefault();
            e.stopPropagation();
            const willOpen = menu.hidden;
            closeLineMenus(menu);
            menu.hidden = !willOpen;
            if (willOpen) positionToolbarMenu(menu, button);
            syncLineToolbar(chart);
        }

        button.addEventListener('pointerup', (e) => {
            lastMorePointerTime = performance.now();
            ignoreNextMoreClick = true;
            toggleMoreMenu(e);
        });
        button.addEventListener('click', (e) => {
            if (ignoreNextMoreClick || e.pointerType || performance.now() - lastMorePointerTime < 500) {
                ignoreNextMoreClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            toggleMoreMenu(e);
        });
    }

    function isDrawingAnyTool() {
        return chart.isDrawingLine || chart.isDrawingInfiniteLine || chart.isDrawingHorizontalLine || chart.isDrawingVerticalLine || chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape || chart.isDrawingAlarm;
    }

    function deactivateDrawingButtons() {
        document.getElementById('tool-line')?.classList.remove('active');
        document.getElementById('tool-infinite-line')?.classList.remove('active');
        document.getElementById('tool-horizontal-line')?.classList.remove('active');
        document.getElementById('tool-vertical-line')?.classList.remove('active');
        document.getElementById('tool-fibonacci')?.classList.remove('active');
        document.getElementById('tool-measure')?.classList.remove('active');
        document.getElementById('tool-rectangle')?.classList.remove('active');
        document.getElementById('tool-ellipse')?.classList.remove('active');
        document.getElementById('tool-alarm')?.classList.remove('active');
    }

    function getAxisLineHit(chart, line, mouseX, mouseY, width, chartHeight) {
        if (!line?.point1) return Infinity;
        const chartWidth = width - AXIS_MARGIN;

        if (line.type === 'horizontal') {
            const y = priceToY(line.point1.y, chartHeight, chart.view, chart.options.scaleType);
            return Number.isFinite(y) && y >= 0 && y <= chartHeight
                ? Math.abs(mouseY - y)
                : Infinity;
        }

        if (line.type === 'vertical') {
            const x = getDrawingPointX(chart, line.point1) * chart.getSlotWidth() + chart.view.offsetX;
            return Number.isFinite(x) && x >= 0 && x <= chartWidth
                ? Math.abs(mouseX - x)
                : Infinity;
        }

        return Infinity;
    }

    function getFibonacciHit(chart, line, mouseX, mouseY, width, chartHeight) {
        if (!line || line.type !== 'fibonacci' || !line.point1 || !line.point2) return Infinity;
        const slotWidth = chart.getSlotWidth();
        const chartWidth = width - AXIS_MARGIN;
        const x1 = getDrawingPointX(chart, line.point1) * slotWidth + chart.view.offsetX;
        const x2 = getDrawingPointX(chart, line.point2) * slotWidth + chart.view.offsetX;
        const startX = Math.max(0, Math.min(x1, x2));
        const endX = chartWidth;
        if (mouseX < startX - 8 || mouseX > endX + 8) return Infinity;

        const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
        let minDistance = Infinity;
        levels.forEach((level) => {
            const price = line.point1.y + (line.point2.y - line.point1.y) * level;
            const y = priceToY(price, chartHeight, chart.view, chart.options.scaleType);
            minDistance = Math.min(minDistance, Math.abs(mouseY - y));
        });
        return minDistance;
    }

    function getMeasureHit(chart, line, mouseX, mouseY, chartHeight) {
        if (!line || line.type !== 'measure' || !line.point1 || !line.point2) return Infinity;
        const slotWidth = chart.getSlotWidth();
        const x1 = getDrawingPointX(chart, line.point1) * slotWidth + chart.view.offsetX;
        const x2 = getDrawingPointX(chart, line.point2) * slotWidth + chart.view.offsetX;
        const y1 = priceToY(line.point1.y, chartHeight, chart.view, chart.options.scaleType);
        const y2 = priceToY(line.point2.y, chartHeight, chart.view, chart.options.scaleType);
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        if (mouseX >= left && mouseX <= right && mouseY >= top && mouseY <= bottom) return 0;
        if (mouseX < left - 8 || mouseX > right + 8 || mouseY < top - 8 || mouseY > bottom + 8) return Infinity;
        const edgeDistance = Math.min(Math.abs(mouseX - left), Math.abs(mouseX - right), Math.abs(mouseY - top), Math.abs(mouseY - bottom));
        return Math.min(edgeDistance, distanceToLineSegment(mouseX, mouseY, x1, y1, x2, y2));
    }

    // Inside a shape counts as on it, as with the measure box: shapes are filled,
    // so that is where they are picked up and dragged from.
    function getShapeHit(chart, line, mouseX, mouseY, chartHeight) {
        const corners = getShapeCorners(chart, line, chartHeight, chart.getSlotWidth());
        if (!corners) return Infinity;
        const { x1, y1, x2, y2 } = corners;
        if (line.type === 'ellipse') {
            const rx = Math.max(0.5, Math.abs(x2 - x1) / 2);
            const ry = Math.max(0.5, Math.abs(y2 - y1) / 2);
            const dx = mouseX - (x1 + x2) / 2;
            const dy = mouseY - (y1 + y2) / 2;
            const scaled = Math.hypot(dx / rx, dy / ry);
            if (scaled <= 1) return 0;
            // Distance to the edge along the ray from the centre: close enough
            // for picking, exact for a circle.
            return Math.hypot(dx, dy) * (1 - 1 / scaled);
        }
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        const outsideX = Math.max(left - mouseX, 0, mouseX - right);
        const outsideY = Math.max(top - mouseY, 0, mouseY - bottom);
        return Math.hypot(outsideX, outsideY);
    }

    function findDrawingAt(mouseX, mouseY, width, chartHeight, hitRadius = getLineHitRadius(chart)) {
        const candleWidth = chart.getCandleWidth();
        const spacing = chart.getBarSpacing();
        let minDistance = Infinity;
        let closestLineIndex = -1;

        chart.lines.forEach((line, index) => {
            if (!line || (!line.start && !line.point1) || chart.isLineHidden(line)) return;
            let distance = Infinity;
            if (line.type === 'fibonacci') {
                distance = getFibonacciHit(chart, line, mouseX, mouseY, width, chartHeight);
            } else if (line.type === 'measure') {
                distance = getMeasureHit(chart, line, mouseX, mouseY, chartHeight);
            } else if (SHAPE_TYPES.includes(line.type)) {
                distance = getShapeHit(chart, line, mouseX, mouseY, chartHeight);
            } else if (line.type === 'horizontal' || line.type === 'vertical') {
                distance = getAxisLineHit(chart, line, mouseX, mouseY, width, chartHeight);
            } else {
                const points = getLinePoints(chart, line, width, chartHeight, candleWidth, spacing, 50);
                for (let i = 0; i < points.length - 1; i++) {
                    distance = Math.min(distance, distanceToLineSegment(mouseX, mouseY, points[i].x, points[i].y, points[i + 1].x, points[i + 1].y));
                }
            }
            if (distance < minDistance && distance < hitRadius) {
                minDistance = distance;
                closestLineIndex = index;
            }
        });

        return closestLineIndex;
    }

    function updatePointTimeFromX(point) {
        if (!point) return;
        const slotWidth = chart.getSlotWidth();
        const centerOffset = slotWidth > 0 ? chart.getCandleWidth() / 2 / slotWidth : 0;
        const date = chart.getDateForIndex?.(Math.round(point.x - centerOffset));
        if (date) {
            point.time = toIntervalKey(date, chart.getIntervalSpec());
        } else {
            delete point.time;
        }
    }

    function updateDrawingTimes(line) {
        if (!line) return;
        if (line.type === 'finite') {
            updatePointTimeFromX(line.start);
            updatePointTimeFromX(line.end);
        } else if (line.type === 'horizontal' || line.type === 'vertical') {
            updatePointTimeFromX(line.point1);
        } else {
            updatePointTimeFromX(line.point1);
            updatePointTimeFromX(line.point2);
        }
    }

    function finalizeSelectedDrawingTimes() {
        // Drawing points stay in free chart coordinates so they can live outside candle data.
    }

    function toFreeDrawingPoint(point) {
        return point ? { x: point.x, y: point.y } : null;
    }

    function offsetDrawingPoint(point, chartHeight) {
        if (!point) return;
        const priceTop = yToPrice(0, chartHeight, chart.view, chart.options.scaleType);
        const priceOffset = yToPrice(28, chartHeight, chart.view, chart.options.scaleType);
        if (chart.options.scaleType === 'logarithmic') {
            const ratio = priceTop / Math.max(priceOffset, 1e-10);
            point.y *= Number.isFinite(ratio) && ratio > 0 ? ratio : 1.04;
        } else {
            point.y += priceTop - priceOffset;
        }
    }

    function offsetDrawingObject(line, chartHeight) {
        if (!line) return;
        if (line.type === 'finite') {
            offsetDrawingPoint(line.start, chartHeight);
            offsetDrawingPoint(line.end, chartHeight);
        } else if (line.point1 && line.point2) {
            offsetDrawingPoint(line.point1, chartHeight);
            offsetDrawingPoint(line.point2, chartHeight);
        } else if (line.point1) {
            offsetDrawingPoint(line.point1, chartHeight);
        }
    }

    // The clipboard holds every drawing that was selected when it was copied, in
    // selection order. copiedDrawing (the first) is kept for what only asks
    // whether there is anything to paste.
    function setClipboard(drawings, sources) {
        chart.copiedDrawings = drawings;
        chart.copiedSources = sources;
        chart.copiedDrawing = drawings[0] || null;
    }

    function pasteCopiedDrawing() {
        chart.showHiddenLines?.();
        if (!chart.copiedDrawing) return;
        const copied = chart.copiedDrawings?.length ? chart.copiedDrawings : [chart.copiedDrawing];
        const sources = chart.copiedSources || [];
        const pasted = copied.map(cloneDrawing);
        if (!pasted.every(Boolean)) {
            setClipboard([], []);
            syncLineToolbar(chart);
            return;
        }
        const before = captureDrawingState(chart);
        const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;
        pasted.forEach((pastedLine, index) => {
            offsetDrawingObject(pastedLine, chartHeight);
            // A pasted alarm is a separate alarm: fresh id, and armed again even if the
            // one it was copied from had already fired.
            if (pastedLine.alarm) {
                pastedLine.alarm = { ...pastedLine.alarm, id: createAlarmId(), state: 'armed' };
            }
            // A paste joins the drawing it came from: a set of parallels built by
            // copy-and-drag is one group, which clicking any of them picks out together.
            const source = sources[index] && lines.includes(sources[index]) ? sources[index] : null;
            const groupId = pastedLine.groupId || source?.groupId || createAlarmId();
            if (source && !source.groupId) source.groupId = groupId;
            pastedLine.groupId = groupId;
            lines.push(pastedLine);
        });
        pushDrawingHistory(chart, before);
        pasted.forEach(pastedLine => chart.emitAlarmChange('create', pastedLine));
        // What was just pasted is what is selected, ready to drag into place.
        chart.selectedLineIndex = chart.linesLocked ? -1 : lines.indexOf(pasted[0]);
        chart.multiSelection = !chart.linesLocked && pasted.length > 1
            ? { primary: pasted[0], extras: pasted.slice(1) }
            : null;
        chart.hoveredLineIndex = -1;
        chart.activeLineHandle = null;
        chart.isMovingLine = false;
        // The next paste steps on from this one.
        setClipboard(pasted.map(cloneDrawing), sources);
        syncLineToolbar(chart);
        chart.render();
    }

    function copySelectedDrawing() {
        const selected = getSelectedLines(chart);
        const drawings = selected.map(cloneDrawing);
        if (!drawings.length || !drawings.every(Boolean)) return;
        // The originals are kept so the first paste can put each in a group with its copy.
        setClipboard(drawings, selected);
        syncLineToolbar(chart);
    }

    function cutSelectedDrawing() {
        if (chart.linesLocked) return;
        const selected = getSelectedLines(chart);
        const drawings = selected.map(cloneDrawing);
        if (!drawings.length || !drawings.every(Boolean)) return;
        setClipboard(drawings, []);
        deleteSelectedLine(chart);
    }

    function getTouchPoint(touch, rect) {
        return {
            x: touch.clientX - rect.left,
            y: touch.clientY - rect.top,
        };
    }

    function getTouchCenter(touches, rect) {
        const first = getTouchPoint(touches[0], rect);
        const second = getTouchPoint(touches[1], rect);
        return {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2,
        };
    }

    function getTouchDistance(touches) {
        const dx = touches[0].clientX - touches[1].clientX;
        const dy = touches[0].clientY - touches[1].clientY;
        return Math.hypot(dx, dy);
    }

    function clearTouchHold() {
        if (chart.touchHoldTimer) {
            clearTimeout(chart.touchHoldTimer);
            chart.touchHoldTimer = null;
        }
        if (chart.touchCrosshairTimer) {
            clearTimeout(chart.touchCrosshairTimer);
            chart.touchCrosshairTimer = null;
        }
        chart.touchHoldTarget = null;
    }

    function updateTouchCrosshair(point, chartHeight) {
        const candleWidth = chart.getCandleWidth();
        const spacing = chart.getBarSpacing();
        const slotWidth = candleWidth + spacing;
        const candleIndex = Math.max(0, Math.round((point.x - view.offsetX - candleWidth / 2) / slotWidth));
        const snappedX = candleIndex * slotWidth + view.offsetX + candleWidth / 2;
        chart.crosshair = { x: snappedX, y: point.y, candleIndex };
    }

    function updateMouseCrosshair(mouseX, mouseY, chartHeight) {
        if (mouseX > canvas.offsetWidth - AXIS_MARGIN || mouseY > chartHeight || isDrawingAnyTool()) return;
        const candleWidth = chart.getCandleWidth();
        const spacing = chart.getBarSpacing();
        const slotWidth = candleWidth + spacing;
        const candleIndex = Math.max(0, Math.round((mouseX - view.offsetX - candleWidth / 2) / slotWidth));
        const snappedX = candleIndex * slotWidth + view.offsetX + candleWidth / 2;
        chart.crosshair = chart.showCrosshair ? { x: snappedX, y: mouseY, candleIndex } : null;
    }

    // A drag moves every selected drawing; each finite one keeps its own
    // starting point so the whole set moves by the same amount.
    function beginMovingSelectionSnapshot(mouseX, mouseY, chartHeight) {
        chart.movingLineSnapshots = new Map();
        getSelectedLines(chart).forEach(line => beginMovingLineSnapshot(line, mouseX, mouseY, chartHeight));
    }

    function beginMovingLineSnapshot(line, mouseX, mouseY, chartHeight) {
        if (!line || line.type !== 'finite' || !line.start || !line.end) return;
        if (!chart.movingLineSnapshots) chart.movingLineSnapshots = new Map();
        chart.movingLineSnapshots.set(line, {
            mouseX,
            startPrice: yToPrice(mouseY, chartHeight, view, options.scaleType),
            start: {
                x: getDrawingPointX(chart, line.start),
                y: line.start.y,
            },
            end: {
                x: getDrawingPointX(chart, line.end),
                y: line.end.y,
            },
        });
    }

    function scheduleTouchCrosshairHold(point, chartHeight) {
        chart.touchCrosshairTimer = setTimeout(() => {
            chart.touchCrosshairTimer = null;
            chart.touchMode = 'crosshair';
            chart.touchMoved = true;
            chart.touchCrosshairActive = true;
            chart.touchCrosshairPreviousVisibility = chart.showCrosshair;
            chart.showCrosshair = true;
            updateTouchCrosshair(point, chartHeight);
            navigator.vibrate?.(8);
            chart.requestRender();
        }, 320);
    }

    function moveActiveDrawingHandle(mouseX, mouseY, chartHeight) {
        const line = lines[chart.selectedLineIndex];
        if (!line || line.locked || !chart.activeLineHandle) return;

        const width = canvas.offsetWidth;
        const clampedX = Math.max(0, Math.min(width - AXIS_MARGIN, mouseX));
        const clampedY = Math.max(0, Math.min(chartHeight, mouseY));
        const point = getSnappedDrawingPoint(chart, clampedX, clampedY, chartHeight);

        if (!setDrawingHandlePoint(line, chart.activeLineHandle, point)) return;
        chart.snapPoint = point;
        markDrawingDragChanged(chart);
    }

    function moveSelectedDrawing(mouseX, mouseY, chartHeight) {
        const primary = lines[chart.selectedLineIndex];
        if (!primary || primary.locked) {
            chart.isMovingLine = false;
            return;
        }
        getSelectedLines(chart)
            .filter(line => !line.locked)
            .forEach(line => moveDrawingBy(line, mouseX, mouseY, chartHeight));
        chart.lastMouseX = mouseX;
        chart.lastMouseY = mouseY;
    }

    function moveDrawingBy(line, mouseX, mouseY, chartHeight) {
        const candleWidth = chart.getCandleWidth();
        const spacing = chart.getBarSpacing();
        const dx = (mouseX - chart.lastMouseX) / (candleWidth + spacing);
        const previousPrice = yToPrice(chart.lastMouseY, chartHeight, view, options.scaleType);
        const currentPrice = yToPrice(mouseY, chartHeight, view, options.scaleType);
        const dy = currentPrice - previousPrice;
        const logMoveRatio = currentPrice / Math.max(previousPrice, 1e-10);

        if (line.type === 'finite' && line.start && line.end) {
            if (!chart.movingLineSnapshots?.has(line)) beginMovingLineSnapshot(line, chart.lastMouseX, chart.lastMouseY, chartHeight);
            const snapshot = chart.movingLineSnapshots?.get(line);
            const startX = snapshot?.start.x ?? getDrawingPointX(chart, line.start);
            const endX = snapshot?.end.x ?? getDrawingPointX(chart, line.end);
            const rawDx = snapshot
                ? (mouseX - snapshot.mouseX) / (candleWidth + spacing)
                : dx;
            const rawDy = snapshot
                ? currentPrice - snapshot.startPrice
                : dy;
            const rawLogRatio = snapshot
                ? currentPrice / Math.max(snapshot.startPrice, 1e-10)
                : logMoveRatio;
            const moveDx = rawDx;
            const moveDy = rawDy;
            const moveLogRatio = rawLogRatio;

            if (moveDx || moveDy) {
                line.start.x = startX + moveDx;
                line.start.y = options.scaleType === 'logarithmic' ? (snapshot?.start.y ?? line.start.y) * moveLogRatio : (snapshot?.start.y ?? line.start.y) + moveDy;
                line.end.x = endX + moveDx;
                line.end.y = options.scaleType === 'logarithmic' ? (snapshot?.end.y ?? line.end.y) * moveLogRatio : (snapshot?.end.y ?? line.end.y) + moveDy;
                delete line.start.time;
                delete line.end.time;
                markDrawingDragChanged(chart);
            }
        } else if (line.type === 'horizontal' && line.point1) {
            line.point1.y = options.scaleType === 'logarithmic' ? line.point1.y * logMoveRatio : line.point1.y + dy;
            markDrawingDragChanged(chart);
        } else if (line.type === 'vertical' && line.point1) {
            line.point1.x = getDrawingPointX(chart, line.point1) + dx;
            delete line.point1.time;
            markDrawingDragChanged(chart);
        } else if ((line.type === 'infinite' || line.type === 'fibonacci' || line.type === 'measure' || SHAPE_TYPES.includes(line.type)) && line.point1 && line.point2) {
            line.point1.x = getDrawingPointX(chart, line.point1) + dx;
            line.point1.y = options.scaleType === 'logarithmic' ? line.point1.y * logMoveRatio : line.point1.y + dy;
            line.point2.x = getDrawingPointX(chart, line.point2) + dx;
            line.point2.y = options.scaleType === 'logarithmic' ? line.point2.y * logMoveRatio : line.point2.y + dy;
            delete line.point1.time;
            delete line.point2.time;
            markDrawingDragChanged(chart);
        }
    }

    function beginTouchDrawingDrag(target) {
        chart.touchHoldTimer = null;
        chart.touchHoldTarget = null;
        chart.touchMode = 'line-drag';
        chart.touchMoved = true;
        chart.selectedLineIndex = target.lineIndex;
        chart.hoveredLineIndex = target.lineIndex;
        chart.activeLineHandle = null;
        chart.isMovingLine = false;

        const line = lines[target.lineIndex];
        if (!line) return;
        if (!line.locked) {
            if (target.kind === 'handle') {
                chart.activeLineHandle = target.key;
            } else {
                chart.isMovingLine = true;
                beginMovingSelectionSnapshot(chart.lastMouseX, chart.lastMouseY, canvas.offsetHeight - TIME_AXIS_HEIGHT);
            }
            chart.touchDragFeedbackUntil = performance.now() + 260;
            navigator.vibrate?.(8);
            beginDrawingDragHistory(chart);
        }

        syncLineToolbar(chart);
        chart.render();
    }

    function scheduleTouchDrawingHold(target) {
        clearTouchHold();
        chart.touchHoldTarget = target;
        chart.touchHoldTimer = setTimeout(() => beginTouchDrawingDrag(target), 320);
    }

    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        closeLineTextEditor(true);
        closeLineMenus();
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const width = canvas.offsetWidth;
        const height = canvas.offsetHeight;
        const chartHeight = height - TIME_AXIS_HEIGHT;
        const timeScaleAnchorX = width - AXIS_MARGIN;
        const wheelX = normalizeWheelDelta(e.deltaX);
        const wheelY = normalizeWheelDelta(e.deltaY);

        if (mouseX <= width - AXIS_MARGIN && mouseY <= chartHeight) {
            if (Math.abs(wheelX) > Math.abs(wheelY)) {
                stopInertia(chart);
                view.offsetX -= wheelX * 0.68;
                chart.clearTimeRange();
            } else {
                stopInertia(chart);
                chart.zoomTimeAt(timeScaleAnchorX, Math.exp(-wheelY * 0.00095));
            }
            chart.requestRender();
        } else if (mouseX > width - AXIS_MARGIN && mouseY <= chartHeight) {
            chart.zoomPriceAt(mouseY, chartHeight, Math.exp(-wheelY * 0.00045));
            chart.requestRender();
        }
    }, { passive: false });

    canvas.addEventListener('touchstart', (e) => {
        if (!e.touches.length) return;
        e.preventDefault();
        stopInertia(chart);
        closeLineTextEditor(true);
        closeLineMenus();
        clearTouchHold();

        const rect = canvas.getBoundingClientRect();
        const width = canvas.offsetWidth;
        const height = canvas.offsetHeight - TIME_AXIS_HEIGHT;

        chart.touchMoved = false;
        chart.touchLastTime = performance.now();

        if (e.touches.length >= 2) {
            chart.touchMode = 'pinch';
            chart.lastTouchDistance = getTouchDistance(e.touches);
            chart.lastTouchCenter = getTouchCenter(e.touches, rect);
            if (!chart.touchCrosshairActive) chart.crosshair = null;
            return;
        }

        const point = getTouchPoint(e.touches[0], rect);
        chart.lastMouseX = point.x;
        chart.lastMouseY = point.y;
        chart.touchStartX = point.x;
        chart.touchStartY = point.y;
        chart.lastDragTime = performance.now();

        if (point.x > width - AXIS_MARGIN && point.y <= height) {
            chart.touchMode = 'price-axis';
            chart.view.offsetY = 0;
            if (!chart.touchCrosshairActive) chart.crosshair = null;
            return;
        }

        if (point.y > height) {
            chart.touchMode = 'time-axis';
            if (!chart.touchCrosshairActive) chart.crosshair = null;
            return;
        }

        if (isDrawingAnyTool() && point.x <= canvas.offsetWidth - AXIS_MARGIN && point.y <= height) {
            chart.touchMode = 'draw';
            chart.snapPoint = getSnappedDrawingPoint(chart, point.x, point.y, height);
            chart.requestRender();
            return;
        }

        if (point.x <= width - AXIS_MARGIN && point.y <= height) {
            const lineHandle = findLineHandleAt(chart, point.x, point.y, height);
            if (lineHandle) {
                scheduleTouchDrawingHold({ kind: 'handle', lineIndex: lineHandle.lineIndex, key: lineHandle.key });
            } else {
                // Locked: holding brings up the crosshair, there is nothing to drag.
                const closestLineIndex = chart.linesLocked
                    ? -1
                    : findDrawingAt(point.x, point.y, width, height, getLineHitRadius(chart) + 10);
                if (closestLineIndex !== -1) {
                    scheduleTouchDrawingHold({ kind: 'line', lineIndex: closestLineIndex });
                } else {
                    scheduleTouchCrosshairHold(point, height);
                }
            }
        }

        chart.touchMode = 'pan';
    }, { passive: false });

    canvas.addEventListener('touchmove', (e) => {
        if (!chart.touchMode || !e.touches.length) return;
        e.preventDefault();

        const rect = canvas.getBoundingClientRect();
        const width = canvas.offsetWidth;
        const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;

        if (chart.touchMode === 'pinch' && e.touches.length >= 2) {
            const distance = getTouchDistance(e.touches);
            const center = getTouchCenter(e.touches, rect);
            const factor = Math.max(0.92, Math.min(1.08, distance / Math.max(1, chart.lastTouchDistance || distance)));
            chart.zoomTimeAt(Math.min(width - AXIS_MARGIN, Math.max(0, center.x)), factor);
            chart.lastTouchDistance = distance;
            chart.lastTouchCenter = center;
            chart.touchMoved = true;
            chart.requestRender();
            return;
        }

        const point = getTouchPoint(e.touches[0], rect);
        const dx = point.x - chart.lastMouseX;
        const dy = point.y - chart.lastMouseY;
        // Measured from where the finger landed: a real tap wobbles several px, and
        // counting that as a pan would swallow the tap.
        const crossedTapSlop = !chart.touchMoved
            && Math.hypot(point.x - chart.touchStartX, point.y - chart.touchStartY) > TOUCH_TAP_SLOP;
        if (crossedTapSlop) chart.touchMoved = true;
        if (chart.touchHoldTimer && Math.hypot(point.x - chart.touchStartX, point.y - chart.touchStartY) > 9) {
            if (chart.touchHoldTarget?.lineIndex === chart.selectedLineIndex && Math.hypot(point.x - chart.touchStartX, point.y - chart.touchStartY) <= 16) {
                chart.lastMouseX = point.x;
                chart.lastMouseY = point.y;
                return;
            }
            clearTouchHold();
        }
        if (chart.touchCrosshairTimer) {
            if (Math.hypot(point.x - chart.touchStartX, point.y - chart.touchStartY) > 9) {
                clearTouchHold();
            } else {
                return;
            }
        }

        if (chart.touchMode === 'line-drag') {
            if (chart.activeLineHandle && chart.selectedLineIndex !== -1) {
                moveActiveDrawingHandle(point.x, point.y, chartHeight);
                chart.lastMouseX = point.x;
                chart.lastMouseY = point.y;
                chart.requestRender();
            } else if (chart.isMovingLine && chart.selectedLineIndex !== -1) {
                moveSelectedDrawing(point.x, point.y, chartHeight);
                chart.requestRender();
            }
            return;
        }

        if (chart.touchMode === 'crosshair') {
            if (point.x <= width - AXIS_MARGIN && point.y <= chartHeight) {
                updateTouchCrosshair(point, chartHeight);
                chart.requestRender();
            }
            return;
        }

        if (chart.touchMode === 'draw') {
            if (point.x <= width - AXIS_MARGIN && point.y <= chartHeight) {
                chart.snapPoint = getSnappedDrawingPoint(chart, point.x, point.y, chartHeight);
            }
            chart.requestRender();
        } else if (chart.touchMode === 'price-axis') {
            const clampedDy = Math.sign(dy) * Math.min(36, Math.abs(dy));
            chart.view.offsetY = 0;
            chart.zoomPriceAt(chartHeight / 2, chartHeight, Math.exp(-clampedDy * 0.0018));
            chart.requestRender();
        } else if (chart.touchMode === 'time-axis') {
            const clampedDx = Math.sign(dx) * Math.min(36, Math.abs(dx));
            chart.zoomTimeAt(width - AXIS_MARGIN, Math.exp(-clampedDx * 0.0032));
            chart.requestRender();
        } else if (!chart.touchMoved) {
            // Still a tap as far as we can tell; the chart holds still under it.
            return;
        } else if (crossedTapSlop) {
            // The pan starts from here, so the chart does not jump by the slop.
            chart.touchLastTime = performance.now();
        } else {
            const panX = dx * 0.72;
            view.offsetX += panX;
            chart.panPriceByPixels(dy, chartHeight);
            chart.clearTimeRange();

            const now = performance.now();
            const dt = Math.max(1, now - (chart.touchLastTime || now));
            chart.dragVelocityX = panX / dt;
            chart.dragVelocityY = dy / dt;
            chart.touchLastTime = now;
            chart.requestRender();
        }

        chart.lastMouseX = point.x;
        chart.lastMouseY = point.y;
    }, { passive: false });

    canvas.addEventListener('touchend', (e) => {
        if (!chart.touchMode) return;
        e.preventDefault();
        clearTouchHold();

        const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;
        if (chart.touchMode === 'line-drag') {
            finalizeSelectedDrawingTimes();
            finishDrawingDragHistory(chart);
            chart.isMovingLine = false;
            chart.activeLineHandle = null;
            chart.snapPoint = null;
            syncLineToolbar(chart);
            chart.render();
        } else if (chart.touchMode === 'draw' && chart.snapPoint) {
            if (chart.isDrawingHorizontalLine || chart.isDrawingVerticalLine || chart.isDrawingAlarm) {
                const before = captureDrawingState(chart);
                const newLine = {
                    type: chart.isDrawingVerticalLine ? 'vertical' : 'horizontal',
                    scaleType: options.scaleType,
                    color: '#2962ff',
                    width: 2,
                    style: 'solid',
                    text: '',
                    textColor: chart.options.axisColor,
                    textBold: false,
                    textSize: 12,
                    locked: false,
                    point1: toFreeDrawingPoint(chart.snapPoint),
                    ...(chart.isDrawingAlarm ? buildAlarmLine(chart, chart.snapPoint) : {}),
                };
                lines.push(newLine);
                pushDrawingHistory(chart, before);
                chart.emitAlarmChange('create', newLine);
                chart.selectedLineIndex = chart.linesLocked ? -1 : lines.length - 1;
                chart.lineStartPoint = null;
                chart.snapPoint = null;
                chart.isDrawingHorizontalLine = false;
                chart.isDrawingVerticalLine = false;
                chart.isDrawingAlarm = false;
                chart.showCrosshair = true;
                deactivateDrawingButtons();
                document.getElementById('tool-crosshair')?.classList.add('active');
                syncLineToolbar(chart);
                chart.render();
            } else if (chart.lineStartPoint === null) {
                chart.lineStartPoint = chart.snapPoint;
            } else {
                const lineEndPoint = toFreeDrawingPoint(chart.snapPoint);
                const newLine = {
                    type: chart.isDrawingFibonacci ? 'fibonacci' : chart.isDrawingMeasure ? 'measure' : chart.drawingShape ? chart.drawingShape : chart.isDrawingLine ? 'finite' : 'infinite',
                    scaleType: options.scaleType,
                    color: '#2962ff',
                    width: 2,
                    style: 'solid',
                    text: '',
                    textColor: chart.options.axisColor,
                    textBold: false,
                    textSize: 12,
                    locked: false,
                    start: chart.isDrawingLine ? toFreeDrawingPoint(chart.lineStartPoint) : undefined,
                    end: chart.isDrawingLine ? lineEndPoint : undefined,
                    point1: (chart.isDrawingInfiniteLine || chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape) ? toFreeDrawingPoint(chart.lineStartPoint) : undefined,
                    point2: (chart.isDrawingInfiniteLine || chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape) ? lineEndPoint : undefined,
                };
                const before = captureDrawingState(chart);
                lines.push(newLine);
                pushDrawingHistory(chart, before);
                chart.selectedLineIndex = chart.linesLocked ? -1 : lines.length - 1;
                chart.lineStartPoint = null;
                chart.snapPoint = null;
                chart.isDrawingLine = false;
                chart.isDrawingInfiniteLine = false;
                chart.isDrawingHorizontalLine = false;
                chart.isDrawingVerticalLine = false;
                chart.isDrawingFibonacci = false;
                chart.isDrawingMeasure = false;
                chart.drawingShape = null;
                chart.isDrawingAlarm = false;
                chart.showCrosshair = true;
                deactivateDrawingButtons();
                document.getElementById('tool-crosshair')?.classList.add('active');
                syncLineToolbar(chart);
            }
            chart.render();
        } else if (chart.touchMode === 'pan') {
            if (chart.touchMoved) {
                startPanInertia(chart, chartHeight);
            } else {
                if (chart.touchCrosshairActive) {
                    chart.crosshair = null;
                    chart.touchCrosshairActive = false;
                    if (typeof chart.touchCrosshairPreviousVisibility === 'boolean') {
                        chart.showCrosshair = chart.touchCrosshairPreviousVisibility;
                        chart.touchCrosshairPreviousVisibility = null;
                    }
                    chart.render();
                    chart.touchMode = null;
                    chart.lastTouchDistance = 0;
                    chart.lastTouchCenter = null;
                    chart.touchMoved = false;
                    return;
                }
                const width = canvas.offsetWidth;
                const textHit = findLineTextAt(chart, chart.lastMouseX, chart.lastMouseY, width, chartHeight);
                if (textHit) {
                    openLineTextEditor(textHit.lineIndex);
                    chart.touchMode = null;
                    chart.lastTouchDistance = 0;
                    chart.lastTouchCenter = null;
                    chart.touchMoved = false;
                    return;
                }
                const closestLineIndex = findDrawingAt(chart.lastMouseX, chart.lastMouseY, width, chartHeight, getLineHitRadius(chart) + 8);
                chart.selectedLineIndex = closestLineIndex;
                chart.hoveredLineIndex = chart.linesLocked ? -1 : closestLineIndex;
                chart.activeLineHandle = null;
                chart.isMovingLine = false;
                syncLineToolbar(chart);
                chart.render();
            }
        }

        chart.touchMode = null;
        chart.lastTouchDistance = 0;
        chart.lastTouchCenter = null;
        chart.touchMoved = false;
    }, { passive: false });

    canvas.addEventListener('touchcancel', () => {
        clearTouchHold();
        if (chart.touchMode === 'crosshair') {
            chart.render();
        }
        if (chart.touchMode === 'line-drag') {
            finalizeSelectedDrawingTimes();
            finishDrawingDragHistory(chart);
        }
        chart.isMovingLine = false;
        chart.activeLineHandle = null;
        chart.touchMode = null;
        chart.lastTouchDistance = 0;
        chart.lastTouchCenter = null;
        chart.touchMoved = false;
    }, { passive: false });

    canvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        stopInertia(chart);
        closeLineMenus();
        chart.lockedPress = null;
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const width = canvas.offsetWidth;
        const height = canvas.offsetHeight - TIME_AXIS_HEIGHT;

        const textHit = mouseX <= width - AXIS_MARGIN && mouseY <= height
            ? findLineTextAt(chart, mouseX, mouseY, width, height)
            : null;
        if (textHit && !isDrawingAnyTool()) {
            e.preventDefault();
            openLineTextEditor(textHit.lineIndex);
            chart.render();
            return;
        }

        closeLineTextEditor(true);

        if (mouseX > width - AXIS_MARGIN) {
            chart.isResizingY = true;
            chart.view.offsetY = 0;
            chart.lastMouseY = mouseY;
            canvas.style.cursor = 'ns-resize';
            return;
        } else if (mouseY > height) {
            chart.isResizingX = true;
            chart.lastMouseX = mouseX;
            canvas.style.cursor = 'ew-resize';
            return;
        }

        if (mouseX <= width - AXIS_MARGIN && mouseY <= height) {
            // Shift-click adds a drawing to the selection, or takes it out.
            if (e.shiftKey && !isDrawingAnyTool() && !chart.linesLocked) {
                const hit = findDrawingAt(mouseX, mouseY, width, height);
                if (hit !== -1) {
                    toggleInSelection(chart, hit);
                    chart.activeLineHandle = null;
                    chart.isMovingLine = false;
                    syncLineToolbar(chart);
                    chart.render();
                    return;
                }
            }
            const candleWidth = chart.getCandleWidth();
            const spacing = chart.getBarSpacing();
            const selectedHandle = findLineHandleAt(chart, mouseX, mouseY, height);
            if (selectedHandle && selectedHandle.lineIndex === chart.selectedLineIndex && !isDrawingAnyTool()) {
                chart.activeLineHandle = lines[selectedHandle.lineIndex]?.locked ? null : selectedHandle.key;
                if (chart.activeLineHandle) beginDrawingDragHistory(chart);
                syncLineToolbar(chart);
                chart.lastMouseX = mouseX;
                chart.lastMouseY = mouseY;
                canvas.style.cursor = 'grab';
                chart.render();
                return;
            }

            const closestLineIndex = findDrawingAt(mouseX, mouseY, width, height);
            if (closestLineIndex !== -1 && !isDrawingAnyTool() && chart.linesLocked) {
                // Locked: dragging pans the chart as if the drawing were not there;
                // letting go without moving picks it out (see mouseup).
                chart.lockedPress = { lineIndex: closestLineIndex, x: e.clientX, y: e.clientY };
                updateMouseCrosshair(mouseX, mouseY, height);
                chart.isDragging = true;
                chart.snapPoint = null;
                chart.lastMouseX = mouseX;
                chart.lastMouseY = mouseY;
                chart.lastDragTime = performance.now();
                chart.render();
                return;
            }
            if (closestLineIndex !== -1 && !isDrawingAnyTool()) {
                // Pressing on any drawing of a multi-selection drags the whole set;
                // pressing on anything else selects just that drawing.
                const selection = getSelectedLines(chart);
                if (!(selection.length > 1 && selection.includes(lines[closestLineIndex]))) {
                    chart.selectedLineIndex = closestLineIndex;
                }
                chart.isMovingLine = !lines[closestLineIndex]?.locked;
                if (chart.isMovingLine) {
                    beginMovingSelectionSnapshot(mouseX, mouseY, height);
                    beginDrawingDragHistory(chart);
                }
                syncLineToolbar(chart);
                chart.lastMouseX = mouseX;
                chart.lastMouseY = mouseY;
                canvas.style.cursor = chart.isMovingLine ? 'grab' : 'default';
                chart.render();
                return;
            }

            if (selectedHandle && !isDrawingAnyTool()) {
                chart.selectedLineIndex = selectedHandle.lineIndex;
                chart.activeLineHandle = lines[selectedHandle.lineIndex]?.locked ? null : selectedHandle.key;
                if (chart.activeLineHandle) beginDrawingDragHistory(chart);
                syncLineToolbar(chart);
                chart.lastMouseX = mouseX;
                chart.lastMouseY = mouseY;
                canvas.style.cursor = 'grab';
                chart.render();
                return;
            }

            if (isDrawingAnyTool()) {
                const point = getSnappedDrawingPoint(chart, mouseX, mouseY, height);
                chart.snapPoint = point;
                if (chart.isDrawingHorizontalLine || chart.isDrawingVerticalLine || chart.isDrawingAlarm) {
                    const before = captureDrawingState(chart);
                    const newLine = {
                        type: chart.isDrawingVerticalLine ? 'vertical' : 'horizontal',
                        scaleType: options.scaleType,
                        color: '#2962ff',
                        width: 2,
                        style: 'solid',
                        text: '',
                        textColor: chart.options.axisColor,
                        textBold: false,
                        textSize: 12,
                        locked: false,
                        point1: toFreeDrawingPoint(point),
                        ...(chart.isDrawingAlarm ? buildAlarmLine(chart, point) : {}),
                    };
                    lines.push(newLine);
                    pushDrawingHistory(chart, before);
                    chart.emitAlarmChange('create', newLine);
                    chart.selectedLineIndex = chart.linesLocked ? -1 : lines.length - 1;
                    chart.lineStartPoint = null;
                    chart.snapPoint = null;
                    chart.isDrawingHorizontalLine = false;
                    chart.isDrawingVerticalLine = false;
                    chart.isDrawingAlarm = false;
                    chart.showCrosshair = true;
                    deactivateDrawingButtons();
                    document.getElementById('tool-crosshair')?.classList.add('active');
                    document.activeElement?.blur?.();
                    syncLineToolbar(chart);
                    chart.render();
                    return;
                }
                if (chart.lineStartPoint === null) {
                    chart.lineStartPoint = point;
                } else {
                    const lineEndPoint = toFreeDrawingPoint(point);
                    const newLine = {
                        type: chart.isDrawingFibonacci ? 'fibonacci' : chart.isDrawingMeasure ? 'measure' : chart.drawingShape ? chart.drawingShape : chart.isDrawingLine ? 'finite' : 'infinite',
                        scaleType: options.scaleType,
                        color: '#2962ff',
                        width: 2,
                        style: 'solid',
                        text: '',
                        textColor: chart.options.axisColor,
                        textBold: false,
                        textSize: 12,
                        locked: false,
                        start: chart.isDrawingLine ? toFreeDrawingPoint(chart.lineStartPoint) : undefined,
                        end: chart.isDrawingLine ? lineEndPoint : undefined,
                        point1: (chart.isDrawingInfiniteLine || chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape) ? toFreeDrawingPoint(chart.lineStartPoint) : undefined,
                        point2: (chart.isDrawingInfiniteLine || chart.isDrawingFibonacci || chart.isDrawingMeasure || chart.drawingShape) ? lineEndPoint : undefined,
                    };
                    if ((newLine.start || newLine.point1) && (newLine.end || newLine.point2)) {
                        const before = captureDrawingState(chart);
                        lines.push(newLine);
                        pushDrawingHistory(chart, before);
                        chart.selectedLineIndex = chart.linesLocked ? -1 : lines.length - 1;
                        chart.lineStartPoint = null;
                        chart.snapPoint = null;
                        chart.isDrawingLine = false;
                        chart.isDrawingInfiniteLine = false;
                        chart.isDrawingHorizontalLine = false;
                        chart.isDrawingVerticalLine = false;
                        chart.isDrawingFibonacci = false;
                        chart.isDrawingMeasure = false;
                        chart.drawingShape = null;
                        chart.isDrawingAlarm = false;
                        chart.showCrosshair = true;
                        deactivateDrawingButtons();
                        document.getElementById('tool-crosshair')?.classList.add('active');
                        document.activeElement?.blur?.();
                        syncLineToolbar(chart);
                        chart.render();
                    } else {
                        console.warn('Invalid line created:', newLine);
                    }
                }
            } else {
                updateMouseCrosshair(mouseX, mouseY, height);
                chart.selectedLineIndex = -1;
                syncLineToolbar(chart);
                chart.isDragging = true;
                chart.snapPoint = null;
                chart.lastMouseX = mouseX;
                chart.lastMouseY = mouseY;
                chart.lastDragTime = performance.now();
                chart.render();
            }
        } else {
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            chart.isDragging = true;
            chart.snapPoint = null;
            chart.lastMouseX = mouseX;
            chart.lastMouseY = mouseY;
            chart.lastDragTime = performance.now();
            chart.render();
        }
    });

    canvas.addEventListener('dblclick', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const width = canvas.offsetWidth;
        const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;

        const textHit = mouseX <= width - AXIS_MARGIN && mouseY <= chartHeight
            ? findLineTextAt(chart, mouseX, mouseY, width, chartHeight)
            : null;
        if (textHit) {
            openLineTextEditor(textHit.lineIndex);
            return;
        }

        if (mouseX > width - AXIS_MARGIN && mouseY <= chartHeight) {
            chart.setAutoScaleY(true);
            chart.render();
        }
    });

    canvas.addEventListener('click', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        updateMouseCrosshair(mouseX, mouseY, canvas.offsetHeight - TIME_AXIS_HEIGHT);
        chart.render();
    });

    canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const width = canvas.offsetWidth;
        const height = canvas.offsetHeight;
        const chartHeight = height - TIME_AXIS_HEIGHT;

        if (chart.isResizingY) {
            const dy = mouseY - chart.lastMouseY;
            const clampedDy = Math.sign(dy) * Math.min(40, Math.abs(dy));
            chart.view.offsetY = 0;
            chart.zoomPriceAt(chartHeight / 2, chartHeight, Math.exp(-clampedDy * 0.0018));
            chart.lastMouseY = mouseY;
            canvas.style.cursor = 'ns-resize';
            chart.requestRender();
        } else if (chart.isResizingX) {
            const dx = mouseX - chart.lastMouseX;
            const clampedDx = Math.sign(dx) * Math.min(40, Math.abs(dx));
            chart.zoomTimeAt(width - AXIS_MARGIN, Math.exp(-clampedDx * 0.0032));
            chart.lastMouseX = mouseX;
            canvas.style.cursor = 'ew-resize';
            chart.requestRender();
        } else if (chart.isDragging) {
            const dx = mouseX - chart.lastMouseX;
            const dy = mouseY - chart.lastMouseY;
            const panX = dx * 0.62;
            view.offsetX += panX;
            chart.panPriceByPixels(dy, chartHeight);
            chart.clearTimeRange();
            const now = performance.now();
            const dt = Math.max(1, now - (chart.lastDragTime || now));
            chart.dragVelocityX = panX / dt;
            chart.dragVelocityY = dy / dt;
            chart.lastDragTime = now;
            chart.lastMouseX = mouseX;
            chart.lastMouseY = mouseY;
            canvas.style.cursor = 'move';
            chart.requestRender();
        } else if (chart.activeLineHandle && chart.selectedLineIndex !== -1) {
            if (mouseX > width - AXIS_MARGIN || mouseY > chartHeight) {
                canvas.style.cursor = 'grabbing';
                return;
            }
            const line = lines[chart.selectedLineIndex];
            const point = getSnappedDrawingPoint(chart, mouseX, mouseY, chartHeight);
            if (line && setDrawingHandlePoint(line, chart.activeLineHandle, toFreeDrawingPoint(point))) {
                chart.snapPoint = point;
                markDrawingDragChanged(chart);
            }
            canvas.style.cursor = 'grabbing';
            chart.requestRender();
        } else if (chart.isMovingLine && chart.selectedLineIndex !== -1) {
            const line = lines[chart.selectedLineIndex];
            if (line.locked) {
                chart.isMovingLine = false;
                canvas.style.cursor = 'default';
                return;
            }
            moveSelectedDrawing(mouseX, mouseY, chartHeight);
            canvas.style.cursor = 'grabbing';
            chart.requestRender();
        } else if (isDrawingAnyTool()) {
            chart.hoveredLineIndex = -1;
            if (mouseX > width - AXIS_MARGIN || mouseY > chartHeight) {
                chart.snapPoint = null;
                canvas.style.cursor = 'crosshair';
            } else {
                chart.snapPoint = getSnappedDrawingPoint(chart, mouseX, mouseY, chartHeight);
                canvas.style.cursor = 'crosshair';
            }
            chart.requestRender();
        } else if (!isDrawingAnyTool()) {
            if (mouseX > width - AXIS_MARGIN) {
                chart.crosshair = null;
                canvas.style.cursor = 'ns-resize';
            } else if (mouseY > chartHeight) {
                chart.crosshair = null;
                canvas.style.cursor = 'ew-resize';
            } else {
                const candleWidth = chart.getCandleWidth();
                const spacing = chart.getBarSpacing();
                const slotWidth = candleWidth + spacing;
                const candleIndex = Math.max(0, Math.round((mouseX - view.offsetX - candleWidth / 2) / slotWidth));
                const snappedX = candleIndex * slotWidth + view.offsetX + candleWidth / 2;
                chart.crosshair = chart.showCrosshair ? { x: snappedX, y: mouseY, candleIndex } : null;
                const lineHandle = findLineHandleAt(chart, mouseX, mouseY, chartHeight);
                const textHitBeforeLineCheck = findLineTextAt(chart, mouseX, mouseY, width, chartHeight);
                const hitRadius = getLineHitRadius(chart);
                const hoveredLineIndex = lineHandle ? -1 : findDrawingAt(mouseX, mouseY, width, chartHeight, hitRadius);
                const isNearLine = hoveredLineIndex !== -1;
                chart.hoveredLineIndex = lineHandle
                    ? lineHandle.lineIndex
                    : textHitBeforeLineCheck
                        ? textHitBeforeLineCheck.lineIndex
                        : chart.linesLocked ? -1 : hoveredLineIndex;
                const textHit = findLineTextAt(chart, mouseX, mouseY, width, chartHeight);
            canvas.style.cursor = textHit ? 'text' : lineHandle ? 'grab' : isNearLine ? 'pointer' : 'default';
            }
            chart.requestRender();
        } else {
            chart.hoveredLineIndex = -1;
            canvas.style.cursor = 'default';
        }
    });

    document.addEventListener('mouseup', (e) => {
        if (e.button === 0) {
            const press = chart.lockedPress;
            chart.lockedPress = null;
            const pickedLocked = !!press && chart.linesLocked && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 3;
            if (pickedLocked) {
                chart.selectedLineIndex = press.lineIndex;
                chart.requestRender();
            }
            const shouldInertia = !pickedLocked && chart.isDragging && !chart.isMovingLine && !chart.activeLineHandle && !chart.isResizingX && !chart.isResizingY;
            const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;
            finalizeSelectedDrawingTimes();
            finishDrawingDragHistory(chart);
            chart.isDragging = false;
            chart.isMovingLine = false;
            chart.activeLineHandle = null;
            chart.hoveredLineIndex = -1;
            chart.isResizingY = false;
            chart.isResizingX = false;
            if (!isDrawingAnyTool()) {
                chart.snapPoint = null;
            }
            canvas.style.cursor = 'default';
            if (shouldInertia) {
                startPanInertia(chart, chartHeight);
            }
        }
    });

    canvas.addEventListener('mouseleave', () => {
        if (chart.isDragging || chart.isResizingY || chart.isResizingX || chart.isMovingLine || chart.activeLineHandle) {
            const shouldInertia = chart.isDragging && !chart.isMovingLine && !chart.activeLineHandle && !chart.isResizingX && !chart.isResizingY;
            const chartHeight = canvas.offsetHeight - TIME_AXIS_HEIGHT;
            finalizeSelectedDrawingTimes();
            finishDrawingDragHistory(chart);
            chart.isDragging = false;
            chart.isMovingLine = false;
            chart.activeLineHandle = null;
            chart.hoveredLineIndex = -1;
            chart.isResizingY = false;
            chart.isResizingX = false;
            if (!isDrawingAnyTool()) {
                chart.snapPoint = null;
            }
            canvas.style.cursor = 'default';
            if (shouldInertia) {
                startPanInertia(chart, chartHeight);
            } else {
                chart.render();
            }
        }
    });

    document.addEventListener('keydown', (e) => {
        if (lineTextEditor && !lineTextEditor.hidden) return;
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !isEditableTarget(e.target)) {
            const key = e.key.toLowerCase();
            if (key === 'z') {
                if (undoDrawingChange(chart)) e.preventDefault();
                return;
            }
            if (key === 'c' && chart.selectedLineIndex !== -1) {
                copySelectedDrawing();
                e.preventDefault();
                return;
            }
            if (key === 'x' && chart.selectedLineIndex !== -1) {
                cutSelectedDrawing();
                e.preventDefault();
                return;
            }
            if (key === 'v' && chart.copiedDrawing) {
                pasteCopiedDrawing();
                e.preventDefault();
                return;
            }
        }
        // Backspace in the custom-interval box is editing a number, not deleting the line.
        if ((e.key === 'Delete' || e.key === 'Backspace') && chart.selectedLineIndex !== -1 && !isEditableTarget(e.target)) {
            deleteSelectedLine(chart);
        }
    });

    document.addEventListener('click', (e) => {
        if (e.target?.closest?.('#line-toolbar')) return;
        closeLineMenus();
    });

    // Scale: one button that flips between linear and log. Its icon shows the scale
    // in use: a straight line for linear, a curve that flattens out for log.
    const scaleButton = document.getElementById('scale-button');
    if (scaleButton) {
        const syncScaleButton = () => {
            const log = options.scaleType === 'logarithmic';
            scaleButton.classList.toggle('log', log);
            scaleButton.title = log ? 'Log scale — switch to linear' : 'Linear scale — switch to log';
            scaleButton.setAttribute('aria-label', scaleButton.title);
        };
        scaleButton.addEventListener('click', () => {
            lines.forEach((line) => {
                if (line && !line.scaleType) line.scaleType = options.scaleType;
            });
            options.scaleType = options.scaleType === 'logarithmic' ? 'linear' : 'logarithmic';
            chart.setAutoScaleY(true);
            view.priceStep = null;
            chart.render();
            syncScaleButton();
        });
        syncScaleButton();
    } else {
        console.error('scale-button element not found');
    }

    document.getElementById('tool-undo')?.addEventListener('click', () => {
        closeLineTextEditor(true);
        undoDrawingChange(chart);
    });

    const hideLinesButton = document.getElementById('tool-hide-lines');
    const setLinesHidden = (hidden) => {
        closeLineTextEditor(true);
        chart.setLinesHidden(hidden);
        syncLineToolbar(chart);
        hideLinesButton?.classList.toggle('active', chart.linesHidden);
        hideLinesButton?.setAttribute('aria-pressed', String(chart.linesHidden));
        const label = chart.linesHidden ? 'Show drawings' : 'Hide drawings';
        hideLinesButton?.setAttribute('title', label);
        hideLinesButton?.setAttribute('aria-label', label);
    };
    hideLinesButton?.addEventListener('click', () => setLinesHidden(!chart.linesHidden));
    // A line drawn or pasted while the rest are hidden would vanish the moment
    // it was finished, so picking up a drawing tool brings them all back.
    // Capture phase on the menu, so it runs even if a tool's own handler stops
    // the click from going any further.
    const SHAPE_TOOL_IDS = { 'tool-rectangle': 'rectangle', 'tool-ellipse': 'ellipse' };
    const DRAWING_TOOL_IDS = ['tool-alarm', 'tool-line', 'tool-infinite-line', 'tool-horizontal-line', 'tool-vertical-line', 'tool-fibonacci', 'tool-measure', ...Object.keys(SHAPE_TOOL_IDS)];
    document.getElementById('tool-menu')?.addEventListener('click', (e) => {
        const button = e.target?.closest?.('button');
        if (chart.linesHidden && DRAWING_TOOL_IDS.includes(button?.id)) setLinesHidden(false);
        // Picking any other tool puts down an armed shape tool, so the older
        // tools' handlers need not know the shapes exist.
        if (button && (DRAWING_TOOL_IDS.includes(button.id) || button.id === 'tool-crosshair') && !SHAPE_TOOL_IDS[button.id] && chart.drawingShape) {
            chart.drawingShape = null;
            Object.keys(SHAPE_TOOL_IDS).forEach(id => document.getElementById(id)?.classList.remove('active'));
        }
    }, true);
    const lockLinesButton = document.getElementById('tool-lock-lines');
    const syncLockLinesButton = () => {
        lockLinesButton?.classList.toggle('active', chart.linesLocked);
        lockLinesButton?.setAttribute('aria-pressed', String(chart.linesLocked));
        const label = chart.linesLocked ? 'Unlock drawings' : 'Lock drawings';
        lockLinesButton?.setAttribute('title', label);
        lockLinesButton?.setAttribute('aria-label', label);
    };
    lockLinesButton?.addEventListener('click', () => {
        closeLineTextEditor(true);
        chart.setLinesLocked(!chart.linesLocked);
        syncLineToolbar(chart);
        syncLockLinesButton();
    });
    syncLockLinesButton();
    chart.showHiddenLines = () => {
        if (chart.linesHidden) setLinesHidden(false);
    };

    setupColorMenu({
        buttonId: 'line-color-button',
        menuId: 'line-color-menu',
        inputId: 'line-color',
        swatchId: 'line-color-swatch',
        field: 'color',
        fallback: '#2962ff',
    });
    setupChoiceMenu({
        buttonId: 'line-width-button',
        menuId: 'line-width-menu',
        onSelect: (value) => mutateSelectedLine(chart, line => { line.width = value || 2; }),
    });
    setupColorMenu({
        buttonId: 'line-text-color-button',
        menuId: 'line-text-color-menu',
        inputId: 'line-text-color',
        swatchId: 'line-text-color-swatch',
        field: 'textColor',
        fallback: '#131722',
    });
    setupLineStyleMenu();
    setupChoiceMenu({
        buttonId: 'line-text-size-button',
        menuId: 'line-text-size-menu',
        onSelect: (value) => mutateSelectedLine(chart, line => { line.textSize = value || 12; }),
    });
    setupMoreMenu();

    const lineToolbarElement = document.getElementById('line-toolbar');
    let toolbarMenuPointerHandled = false;
    const toolbarMenuButtons = {
        'line-color-button': 'line-color-menu',
        'line-style-button': 'line-style-menu',
        'line-width-button': 'line-width-menu',
        'line-text-color-button': 'line-text-color-menu',
        'line-text-size-button': 'line-text-size-menu',
        'line-more-button': 'line-more-menu',
    };
    function handleToolbarMenuToggle(e) {
        const button = e.target?.closest?.(Object.keys(toolbarMenuButtons).map(id => `#${id}`).join(','));
        if (!button) return;
        if (e.type === 'click' && toolbarMenuPointerHandled) {
            toolbarMenuPointerHandled = false;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation?.();
            return;
        }

        const menu = document.getElementById(toolbarMenuButtons[button.id]);
        if (!menu) return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (e.type === 'pointerup') toolbarMenuPointerHandled = true;

        const willOpen = menu.hidden;
        closeLineMenus(menu);
        menu.hidden = !willOpen;
        if (willOpen) positionToolbarMenu(menu, button);
        syncLineToolbar(chart);
    }
    lineToolbarElement?.addEventListener('pointerup', handleToolbarMenuToggle, true);
    lineToolbarElement?.addEventListener('click', handleToolbarMenuToggle, true);

    function setupMobileCopyPasteButton(buttonId, action) {
        const button = document.getElementById(buttonId);
        if (!button) return;
        let lastPointerTime = 0;
        button.addEventListener('pointerup', (e) => {
            if (button.disabled) return;
            e.preventDefault();
            e.stopPropagation();
            lastPointerTime = performance.now();
            closeLineMenus();
            action();
        });
        button.addEventListener('click', (e) => {
            if (button.disabled || performance.now() - lastPointerTime < 500) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.stopPropagation();
            closeLineMenus();
            action();
        });
    }
    function setupPointerButton(buttonId, action) {
        const button = document.getElementById(buttonId);
        if (!button) return;
        let lastPointerTime = 0;
        button.addEventListener('pointerup', (e) => {
            if (button.disabled) return;
            e.preventDefault();
            e.stopPropagation();
            lastPointerTime = performance.now();
            closeLineMenus();
            action();
        });
        button.addEventListener('click', (e) => {
            if (button.disabled || performance.now() - lastPointerTime < 500) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.stopPropagation();
            closeLineMenus();
            action();
        });
    }
    setupMobileCopyPasteButton('line-copy', copySelectedDrawing);
    setupMobileCopyPasteButton('line-paste', pasteCopiedDrawing);
    setupMobileCopyPasteButton('line-more-copy', copySelectedDrawing);
    setupMobileCopyPasteButton('line-more-cut', cutSelectedDrawing);
    setupMobileCopyPasteButton('line-more-paste', pasteCopiedDrawing);
    setupMobileCopyPasteButton('line-more-lock', () => {
        mutateSelectedLine(chart, line => { line.locked = !line.locked; });
    });
    setupMobileCopyPasteButton('line-more-delete', () => {
        deleteSelectedLine(chart);
    });
    setupPointerButton('line-text-bold', () => {
        mutateSelectedLine(chart, line => { line.textBold = !line.textBold; });
    });
    setupPointerButton('line-lock', () => {
        mutateSelectedLine(chart, line => { line.locked = !line.locked; });
    });
    setupPointerButton('line-delete', () => {
        deleteSelectedLine(chart);
    });
    setupPointerButton('line-alarm-important', () => {
        mutateSelectedAlarm(chart, (alarm) => {
            alarm.important = !alarm.important;
        });
    });
    setupPointerButton('line-alarm-direction', () => {
        mutateSelectedAlarm(chart, (alarm) => {
            alarm.direction = alarm.direction === 'above' ? 'below' : 'above';
        });
    });
    setupPointerButton('line-alarm-pause', () => {
        mutateSelectedAlarm(chart, (alarm) => {
            alarm.state = alarm.state === 'paused' ? 'armed' : 'paused';
        });
    });

    setupIntervalPicker(chart);

    const crosshairButton = document.getElementById('tool-crosshair');
    if (crosshairButton) {
        crosshairButton.classList.add('active');
        crosshairButton.addEventListener('click', () => {
            chart.showCrosshair = !chart.showCrosshair;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            crosshairButton.classList.toggle('active');
            deactivateDrawingButtons();
            chart.render();
        });
    } else {
        console.error('tool-crosshair element not found');
    }

    const maButton = document.getElementById('tool-ma');
    if (maButton) {
        maButton.addEventListener('click', () => {
            openMAModal(chart);
        });
    } else {
        console.error('tool-ma element not found');
    }

    const lineButton = document.getElementById('tool-line');
    if (lineButton) {
        lineButton.addEventListener('click', () => {
            chart.isDrawingLine = !chart.isDrawingLine;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingLine;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            lineButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingLine);
            document.getElementById('tool-infinite-line')?.classList.remove('active');
            document.getElementById('tool-horizontal-line')?.classList.remove('active');
            document.getElementById('tool-vertical-line')?.classList.remove('active');
            document.getElementById('tool-fibonacci')?.classList.remove('active');
            document.getElementById('tool-measure')?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-line element not found');
    }

    const infiniteLineButton = document.getElementById('tool-infinite-line');
    if (infiniteLineButton) {
        infiniteLineButton.addEventListener('click', () => {
            chart.isDrawingInfiniteLine = !chart.isDrawingInfiniteLine;
            chart.isDrawingLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingInfiniteLine;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            infiniteLineButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingInfiniteLine);
            lineButton?.classList.remove('active');
            document.getElementById('tool-horizontal-line')?.classList.remove('active');
            document.getElementById('tool-vertical-line')?.classList.remove('active');
            document.getElementById('tool-fibonacci')?.classList.remove('active');
            document.getElementById('tool-measure')?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-infinite-line element not found');
    }

    const horizontalLineButton = document.getElementById('tool-horizontal-line');
    if (horizontalLineButton) {
        horizontalLineButton.addEventListener('click', () => {
            chart.isDrawingHorizontalLine = !chart.isDrawingHorizontalLine;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingHorizontalLine;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            horizontalLineButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingHorizontalLine);
            lineButton?.classList.remove('active');
            infiniteLineButton?.classList.remove('active');
            document.getElementById('tool-vertical-line')?.classList.remove('active');
            fibonacciButton?.classList.remove('active');
            measureButton?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-horizontal-line element not found');
    }

    const verticalLineButton = document.getElementById('tool-vertical-line');
    if (verticalLineButton) {
        verticalLineButton.addEventListener('click', () => {
            chart.isDrawingVerticalLine = !chart.isDrawingVerticalLine;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingVerticalLine;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            verticalLineButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingVerticalLine);
            lineButton?.classList.remove('active');
            infiniteLineButton?.classList.remove('active');
            horizontalLineButton?.classList.remove('active');
            fibonacciButton?.classList.remove('active');
            measureButton?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-vertical-line element not found');
    }

    const fibonacciButton = document.getElementById('tool-fibonacci');
    if (fibonacciButton) {
        fibonacciButton.addEventListener('click', () => {
            chart.isDrawingFibonacci = !chart.isDrawingFibonacci;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingFibonacci;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            fibonacciButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingFibonacci);
            lineButton?.classList.remove('active');
            infiniteLineButton?.classList.remove('active');
            horizontalLineButton?.classList.remove('active');
            verticalLineButton?.classList.remove('active');
            document.getElementById('tool-measure')?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-fibonacci element not found');
    }

    const measureButton = document.getElementById('tool-measure');
    if (measureButton) {
        measureButton.addEventListener('click', () => {
            chart.isDrawingMeasure = !chart.isDrawingMeasure;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingAlarm = false;
            chart.showCrosshair = !chart.isDrawingMeasure;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            measureButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingMeasure);
            lineButton?.classList.remove('active');
            infiniteLineButton?.classList.remove('active');
            horizontalLineButton?.classList.remove('active');
            verticalLineButton?.classList.remove('active');
            fibonacciButton?.classList.remove('active');
            document.getElementById('tool-alarm')?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-measure element not found');
    }

    // Rectangle and ellipse: two clicks for opposite corners, like the measure box.
    Object.entries(SHAPE_TOOL_IDS).forEach(([id, shape]) => {
        const button = document.getElementById(id);
        if (!button) return;
        button.addEventListener('click', () => {
            const arming = chart.drawingShape !== shape;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.isDrawingAlarm = false;
            chart.drawingShape = arming ? shape : null;
            chart.showCrosshair = !arming;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            deactivateDrawingButtons();
            button.classList.toggle('active', arming);
            crosshairButton?.classList.toggle('active', !arming);
            chart.render();
        });
    });

    // Same two-step flow as the horizontal line: arm the tool, move to preview,
    // click to drop. The line is a horizontal line; only the alarm field differs.
    const alarmButton = document.getElementById('tool-alarm');
    if (alarmButton) {
        alarmButton.addEventListener('click', () => {
            chart.isDrawingAlarm = !chart.isDrawingAlarm;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.showCrosshair = !chart.isDrawingAlarm;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            chart.selectedLineIndex = -1;
            syncLineToolbar(chart);
            alarmButton.classList.toggle('active');
            crosshairButton?.classList.toggle('active', !chart.isDrawingAlarm);
            lineButton?.classList.remove('active');
            infiniteLineButton?.classList.remove('active');
            horizontalLineButton?.classList.remove('active');
            verticalLineButton?.classList.remove('active');
            fibonacciButton?.classList.remove('active');
            measureButton?.classList.remove('active');
            chart.render();
        });
    } else {
        console.error('tool-alarm element not found');
    }

    const resetButton = document.getElementById('tool-reset');
    if (resetButton) {
        resetButton.addEventListener('click', () => {
            const beforeDrawingsReset = lines.length ? captureDrawingState(chart) : null;
            const alarmsBeforeReset = snapshotAlarms(chart);
            view.offsetY = 0;
            view.scaleX = 1;
            view.scaleY = 1;
            view.offsetX = (canvas.offsetWidth - AXIS_MARGIN) - ((dataManager.data.length - 1) * chart.getSlotWidth()) - chart.getCandleWidth();
            chart.setAutoScaleY(true);
            chart.clearTimeRange();
            chart.clampOffsetX();
            lines.length = 0;
            if (beforeDrawingsReset) pushDrawingHistory(chart, beforeDrawingsReset);
            emitAlarmDiff(chart, alarmsBeforeReset, new Map());
            chart.selectedLineIndex = -1;
            chart.isDrawingLine = false;
            chart.isDrawingInfiniteLine = false;
            chart.isDrawingHorizontalLine = false;
            chart.isDrawingVerticalLine = false;
            chart.isDrawingFibonacci = false;
            chart.isDrawingMeasure = false;
            chart.drawingShape = null;
            chart.isDrawingAlarm = false;
            chart.lineStartPoint = null;
            chart.snapPoint = null;
            chart.activeLineHandle = null;
            deactivateDrawingButtons();
            syncLineToolbar(chart);
            chart.render();
        });
    } else {
        console.error('tool-reset element not found');
    }

    window.addEventListener('resize', () => {
        const isCompactTouch = isCompactViewport();
        if (isCompactTouch && isLineTextEditing()) return;
        updateAppHeight();
        chart.resize();
    });
}
