import { DataManager } from './data-manager.js';
import { initEvents, createAlarmDrawing } from './events.js';
import { AXIS_LABEL, AXIS_LABEL_WIDE, drawAxisPill, placeAxisLabels, renderGrid, renderCandles, renderCrosshair, renderCrosshairAxisLabels, renderDrawingFeedback, renderLines, renderLineAxisLabels } from './rendering.js';
import { renderIndicators, getBollingerPoints, renderBollingerFill, renderBollingerLines } from './indicators.js';
import { renderPriceProfile, hitPriceProfile } from './profile.js';
import { renderPriceBands, hitPriceBands } from './bands.js';
import { priceToY, yToPrice, formatDate, parseDateUTC, toISODate, toIntervalKey, addMonthsClamped, generateMonthTicks, parseIntervalSpec, isSubDailySpec, formatTimeOfDay, DAY_MS, AXIS_MARGIN, DEFAULT_AXIS_MARGIN, setAxisMargin, TIME_AXIS_HEIGHT, CANDLE_SPACING, normalizeDrawing, groupParallelDrawings, ALARM_STATES } from './utils.js';

const DRAWINGS_STORAGE_KEY = 'coin-charts:btc-usd:drawings:v1';
const LINES_LOCKED_STORAGE_KEY = 'coin-charts:lines-locked';

function readLinesLocked() {
    try {
        return localStorage.getItem(LINES_LOCKED_STORAGE_KEY) === '1';
    } catch (error) {
        return false;
    }
}
const CHART_THEMES = {
    light: {
        background: '#ffffff',
        axisBackground: '#ffffff',
        axisColor: '#131722',
        gridColor: '#f0f3fa',
        crosshairColor: '#9aa0aa',
        axisLabelBackground: '#131722',
        axisLabelText: '#ffffff',
        handleFill: '#ffffff',
        handleStroke: '#131722',
        upColor: '#089981',
        downColor: '#f23645',
        lastPriceColor: '#089981',
    },
    dark: {
        background: '#0f131a',
        axisBackground: '#0f131a',
        axisColor: '#c7d0df',
        gridColor: '#222a35',
        crosshairColor: '#6f7b8c',
        axisLabelBackground: '#d7e3f5',
        axisLabelText: '#101419',
        handleFill: '#111827',
        handleStroke: '#d7e3f5',
        upColor: '#22ab94',
        downColor: '#f7525f',
        lastPriceColor: '#22ab94',
    },
};

export class Chart {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.ohlcInfo = canvas.parentElement?.querySelector('#ohlc-info') || null;
        this.dataManager = new DataManager(this);
        const themeName = CHART_THEMES[options.theme] ? options.theme : 'light';
        const theme = CHART_THEMES[themeName];
        this.options = {
            candleWidth: options.candleWidth || 10,
            theme: themeName,
            upColor: options.upColor || theme.upColor,
            downColor: options.downColor || theme.downColor,
            background: options.background || theme.background,
            axisBackground: options.axisBackground || theme.axisBackground,
            axisColor: options.axisColor || theme.axisColor,
            scaleType: options.scaleType || 'linear',
            gridColor: options.gridColor || theme.gridColor,
            crosshairColor: options.crosshairColor || theme.crosshairColor,
            axisLabelBackground: options.axisLabelBackground || theme.axisLabelBackground,
            axisLabelText: options.axisLabelText || theme.axisLabelText,
            handleFill: options.handleFill || theme.handleFill,
            handleStroke: options.handleStroke || theme.handleStroke,
            lastPriceColor: options.lastPriceColor || theme.lastPriceColor,
            priceFormatter: typeof options.priceFormatter === 'function' ? options.priceFormatter : undefined,
            onIntervalRequest: typeof options.onIntervalRequest === 'function' ? options.onIntervalRequest : undefined,
            intervals: Array.isArray(options.intervals) ? options.intervals : undefined,
            onAlarmChange: typeof options.onAlarmChange === 'function' ? options.onAlarmChange : undefined,
            // Where this chart keeps its drawings. The default is one key shared by
            // every chart on the origin, which is fine for the standalone BTC page
            // but lets a host with several charts open in different tabs load one
            // chart's lines into another. Hosts with more than one chart pass their
            // own key per chart.
            storageKey: typeof options.storageKey === 'string' && options.storageKey
                ? options.storageKey
                : DRAWINGS_STORAGE_KEY,
        };
        // Drawings handed over directly win over storage: a host that keeps its
        // own copy needs no round-trip through localStorage, where another tab
        // could overwrite them before the chart reads them.
        this.initialDrawings = Array.isArray(options.drawings) ? options.drawings : null;
        this.view = {
            offsetX: 0,
            scaleX: 1,
            scaleY: 1,
            offsetY: 0,
            minPrice: 0,
            maxPrice: 100,
            minLogPrice: 0,
            maxLogPrice: 2,
            autoScaleY: true,
            timeRange: null,
            priceStep: null,
        };
        this.isDragging = false;
        this.isResizingY = false;
        this.isResizingX = false;
        this.lastMouseX = 0;
        this.lastMouseY = 0;
        this.crosshair = null;
        this.showCrosshair = true;
        this.movingAverages = [
            { enabled: true, period: 7, color: '#0000FF' },   // 7-day MA
            { enabled: true, period: 30, color: '#FF0000' },  // 30-day MA
            { enabled: true, period: 365, color: '#00FF00' }, // 365-day MA
        ];
        // Kept out of movingAverages: downstream code reads that array and relies on its length.
        this.bollinger = { enabled: false, period: 20, mult: 2, color: '#8E5CF7' };
        // Bars against the price axis, from data the host hands in; see profile.js.
        this.priceProfile = null;
        this.priceProfileLayout = null;
        this.priceProfileHover = null;
        // Price bands over time (a heatmap), from the host; see bands.js.
        this.priceBands = null;
        this.priceBandsLayout = null;
        // Extra rows in the indicators dialog, for overlays the host draws or
        // feeds in itself: { id, label, enabled, onChange(enabled) }.
        this.indicatorToggles = [];
        this.isDrawingLine = false;
        this.isDrawingInfiniteLine = false;
        this.isDrawingHorizontalLine = false;
        this.isDrawingVerticalLine = false;
        this.isDrawingFibonacci = false;
        this.isDrawingMeasure = false;
        // 'rectangle' or 'ellipse' while one of the shape tools is armed.
        this.drawingShape = null;
        this.isDrawingAlarm = false;
        this.lineStartPoint = null;
        this.snapPoint = null;
        this.lines = [];
        // Hides every drawing, alarms included, for reading the candles under a
        // busy chart. Display only: the lines stay in this.lines, keep saving,
        // and hidden alarms still fire.
        this.linesHidden = false;
        // Locks every drawing at once, new ones included, so a busy chart can be
        // panned and zoomed without grabbing a line: clicks and drags pass
        // straight through to the chart. Each line's own `locked` is untouched,
        // so unlocking all brings back exactly what was locked before.
        this.linesLocked = readLinesLocked();
        this.selectedLineIndex = -1;
        this.hoveredLineIndex = -1;
        this.isMovingLine = false;
        this.activeLineHandle = null;
        this.drawingHistory = [];
        this.drawingDragSnapshot = null;
        this.drawingDragChanged = false;
        this.renderQueued = false;
        this.resizeFrame = 0;
        // What the phone axis was last fitted to; see updateAxisMargin().
        this.axisFit = null;
        this.inertiaFrame = null;
        this.dragVelocityX = 0;
        this.dragVelocityY = 0;
        this.lastDragTime = 0;
        this.drawingsReady = false;

        this.resizeNow();
        this.dataManager.setData(options.data || [], options.interval || '1D');
        this.loadDrawings();
        initEvents(this);
        this.scrollToLatest();
        this.render();
    }

    // Swap in a fresh series. `baseInterval` declares the granularity of `data`,
    // which is what the host must call when it refetches at a finer interval.
    setData(data, baseInterval = '1D') {
        this.lines.forEach(line => this.ensureDrawingTimes(line));
        this.dataManager.setData(data, baseInterval);
        this.remapDrawingsToInterval();
        this.setAutoScaleY(true);
        this.view.priceStep = null;
        this.view.timeRange = null;
        this.axisFit = null;
        this.scrollToLatest();
        this.render();
        return this.dataManager.data.length > 0;
    }

    setPriceProfile(profile) {
        this.priceProfile = profile || null;
        if (!profile) {
            this.priceProfileLayout = null;
            this.priceProfileHover = null;
        }
        this.requestRender();
    }

    setPriceBands(spec) {
        this.priceBands = spec || null;
        if (!spec) this.priceBandsLayout = null;
        this.requestRender();
    }

    // The band at canvas CSS pixel (x, y), or null.
    priceBandAt(x, y) {
        return hitPriceBands(this.priceBandsLayout, x, y);
    }

    // The x of a moment (ms), between candles where it falls between them, so
    // something that starts mid-candle starts mid-candle. Past either end of
    // the series it carries on at the interval's step.
    getXForTime(ms) {
        const times = this.getCandleTimes();
        const n = times.length;
        if (!n) return NaN;
        const spec = this.getIntervalSpec();
        const step = spec.unit === 'M' ? spec.amount * 30.44 * 86400000 : spec.ms;
        let index;
        if (ms <= times[0]) {
            index = (ms - times[0]) / step;
        } else if (ms >= times[n - 1]) {
            index = n - 1 + (ms - times[n - 1]) / step;
        } else {
            let lo = 0;
            let hi = n - 1;
            while (hi - lo > 1) {
                const mid = (lo + hi) >> 1;
                if (times[mid] <= ms) lo = mid;
                else hi = mid;
            }
            const span = times[hi] - times[lo];
            // A gap in the series (a halt) spans one slot, not the hours it lasted.
            index = lo + (span > 0 ? Math.min(1, (ms - times[lo]) / Math.min(span, step)) : 0);
        }
        return index * (this.getCandleWidth() + this.getBarSpacing()) + this.view.offsetX;
    }

    // The profile row at canvas CSS pixel (x, y), or null.
    priceProfileAt(x, y) {
        return hitPriceProfile(this.priceProfileLayout, x, y);
    }

    setPriceProfileHover(row) {
        const same = (a, b) => (a && b) ? a.top === b.top && a.bottom === b.bottom : a === b;
        if (same(row, this.priceProfileHover)) return;
        this.priceProfileHover = row || null;
        this.requestRender();
    }

    // Add (or replace, by id) a row in the indicators dialog.
    addIndicatorToggle(toggle) {
        this.indicatorToggles = this.indicatorToggles.filter(t => t.id !== toggle.id).concat(toggle);
    }

    setTheme(themeName) {
        const theme = CHART_THEMES[themeName] || CHART_THEMES.light;
        this.options.theme = CHART_THEMES[themeName] ? themeName : 'light';
        this.options.upColor = theme.upColor;
        this.options.downColor = theme.downColor;
        this.options.background = theme.background;
        this.options.axisBackground = theme.axisBackground;
        this.options.axisColor = theme.axisColor;
        this.options.gridColor = theme.gridColor;
        this.options.crosshairColor = theme.crosshairColor;
        this.options.axisLabelBackground = theme.axisLabelBackground;
        this.options.axisLabelText = theme.axisLabelText;
        this.options.handleFill = theme.handleFill;
        this.options.handleStroke = theme.handleStroke;
        this.options.lastPriceColor = theme.lastPriceColor;
        this.render();
    }

    loadDrawings() {
        try {
            let saved = this.initialDrawings;
            this.initialDrawings = null;
            if (!saved) {
                const raw = localStorage.getItem(this.options.storageKey);
                if (!raw) {
                    this.drawingsReady = true;
                    return;
                }
                saved = JSON.parse(raw);
            }
            if (!Array.isArray(saved)) {
                this.drawingsReady = true;
                return;
            }
            this.lines = saved.map(normalizeDrawing).filter(Boolean);
            this.lines.forEach(line => this.ensureDrawingTimes(line));
            groupParallelDrawings(this.lines);
            this.remapDrawingsToInterval();
            this.selectedLineIndex = -1;
            this.hoveredLineIndex = -1;
        } catch (error) {
            console.warn('Unable to load drawings', error);
        } finally {
            this.drawingsReady = true;
        }
    }

    ensurePointTime(point) {
        if (!point || point.time) return;
        const slotWidth = this.getSlotWidth();
        const centerOffset = slotWidth > 0 ? this.getCandleWidth() / 2 / slotWidth : 0;
        const date = this.getDateForIndex(Math.round(point.x - centerOffset));
        if (date) point.time = toIntervalKey(date, this.getIntervalSpec());
    }

    ensureDrawingTimes(line) {
        if (!line) return;
        if (line.type === 'finite') {
            this.ensurePointTime(line.start);
            this.ensurePointTime(line.end);
        } else if (line.type === 'horizontal' || line.type === 'vertical') {
            this.ensurePointTime(line.point1);
        } else {
            this.ensurePointTime(line.point1);
            this.ensurePointTime(line.point2);
        }
    }

    // The drawings as they are saved: what a host mirroring them elsewhere should
    // read, rather than reading them back out of localStorage.
    getDrawings() {
        this.lines.forEach(line => this.ensureDrawingTimes(line));
        return this.lines.map(normalizeDrawing).filter(Boolean);
    }

    saveDrawings() {
        if (!this.drawingsReady) return;
        try {
            const drawings = this.getDrawings();
            localStorage.setItem(this.options.storageKey, JSON.stringify(drawings));
        } catch (error) {
            console.warn('Unable to save drawings', error);
        }
    }

    isLineHidden() {
        return this.linesHidden;
    }

    setLinesHidden(hidden) {
        this.linesHidden = !!hidden;
        if (this.linesHidden) {
            this.selectedLineIndex = -1;
            this.hoveredLineIndex = -1;
            this.activeLineHandle = null;
            this.isMovingLine = false;
        }
        this.render();
    }

    setLinesLocked(locked) {
        this.linesLocked = !!locked;
        try {
            localStorage.setItem(LINES_LOCKED_STORAGE_KEY, this.linesLocked ? '1' : '0');
        } catch (error) {
            // Private windows can refuse storage; the lock still holds for this visit.
        }
        if (this.linesLocked) {
            this.selectedLineIndex = -1;
            this.hoveredLineIndex = -1;
            this.activeLineHandle = null;
            this.isMovingLine = false;
        }
        this.render();
    }

    getLastClose() {
        const last = this.dataManager.data[this.dataManager.data.length - 1];
        return Number.isFinite(last?.close) ? last.close : null;
    }

    // Direction is decided once, at drop time, from where the price sits relative to
    // the latest close. It is stored on the alarm and never recomputed, or the
    // alarm would flip meaning the moment price crosses the line.
    getAlarmDirectionForPrice(price) {
        const lastClose = this.getLastClose();
        if (!Number.isFinite(lastClose) || !Number.isFinite(price)) return 'above';
        return price >= lastClose ? 'above' : 'below';
    }

    // Every alarm currently on the chart, so a host that reloads the page can pick
    // up the alarms restored from localStorage without having seen their creation.
    getAlarms() {
        return this.lines
            .filter(line => line?.alarm && line.type === 'horizontal')
            .map(line => ({ ...line.alarm, price: line.point1?.y }));
    }

    // The library never decides whether an alarm fired; only the host knows the
    // live price, so `triggered` has to be written back in from outside.
    setAlarmState(id, state) {
        if (!ALARM_STATES.includes(state)) return false;
        const line = this.lines.find(item => item?.alarm?.id === id);
        if (!line) return false;
        line.alarm.state = state;
        this.render();
        return true;
    }

    // Draw an alarm the host already knows about — one that exists server-side but
    // whose line was lost, typically because another device overwrote this device's
    // drawings wholesale. The host cannot build a valid drawing itself, which is the
    // whole reason this lives here.
    //
    // Silent by default: the host is telling us about an alarm, not creating one, so
    // reporting `create` back would be a redundant and wrongly-labelled write. Pass
    // `{ emit: true }` when a host's own UI really is creating a new alarm.
    addAlarm(alarm = {}, { emit = false } = {}) {
        const price = alarm?.price;
        if (!Number.isFinite(price) || price <= 0) return null;

        // Restoring the same alarm twice would leave two lines for one server row.
        if (typeof alarm.id === 'string' && alarm.id) {
            const existing = this.lines.find(line => line?.alarm?.id === alarm.id);
            if (existing) return existing;
        }

        // The host has no way to know what a valid time anchor looks like, so pin the
        // line to the latest candle exactly as a hand-drawn one would be.
        const slotWidth = this.getSlotWidth();
        const centerOffset = slotWidth > 0 ? this.getCandleWidth() / 2 / slotWidth : 0;
        const index = Math.max(0, this.dataManager.data.length - 1);

        const line = createAlarmDrawing(this, { x: index + centerOffset, y: price }, alarm);
        this.ensureDrawingTimes(line);
        this.lines.push(line);

        // A restored line was always meant to be on the chart, so backdate it into the
        // undo snapshots too. Without this an undo of an *earlier* edit would drop it
        // and report a delete, and the host would erase a live alarm.
        this.drawingHistory.forEach((state) => {
            const copy = normalizeDrawing(JSON.parse(JSON.stringify(line)));
            if (copy) state.lines.push(copy);
        });

        this.render();
        if (emit) this.emitAlarmChange('create', line);
        return line;
    }

    // Fires only when the alarm's own data changed. Silently a no-op when the host
    // passed no handler, so the standalone demo keeps working.
    emitAlarmChange(action, line) {
        const handler = this.options.onAlarmChange;
        if (typeof handler !== 'function' || !line?.alarm) return;
        try {
            handler({ action, alarm: { ...line.alarm }, price: line.point1?.y });
        } catch (error) {
            console.warn('onAlarmChange handler failed', error);
        }
    }

    updateScaleRanges(minPrice, maxPrice) {
        let safeMinPrice = Number.isFinite(minPrice) ? minPrice : 0;
        let safeMaxPrice = Number.isFinite(maxPrice) ? maxPrice : safeMinPrice + 1;

        if (this.options.scaleType === 'logarithmic') {
            safeMinPrice = Math.max(safeMinPrice, 1e-10);
            safeMaxPrice = Math.max(safeMaxPrice, safeMinPrice + 1e-10);
        } else if (safeMaxPrice <= safeMinPrice) {
            const padding = Math.max(Math.abs(safeMinPrice) * 0.05, 1);
            safeMinPrice -= padding;
            safeMaxPrice += padding;
        }

        const logMinPrice = Math.max(safeMinPrice, 1e-10);
        const logMaxPrice = Math.max(safeMaxPrice, logMinPrice + 1e-10);
        this.view.minPrice = safeMinPrice;
        this.view.maxPrice = safeMaxPrice;
        this.view.minLogPrice = Math.log10(logMinPrice);
        this.view.maxLogPrice = Math.log10(logMaxPrice);
        this.view.scaleY = 1;
        this.view.offsetY = 0;
    }

    setAutoScaleY(enabled) {
        this.view.autoScaleY = enabled;
        if (enabled) {
            this.view.scaleY = 1;
            this.view.offsetY = 0;
        }
    }

    scrollToLatest() {
        this.updateAxisMargin();
        const width = this.canvas.offsetWidth;
        const chartWidth = width - AXIS_MARGIN;
        const lastIndex = this.dataManager.data.length - 1;
        this.view.offsetX = chartWidth - (lastIndex * this.getSlotWidth()) - this.getCandleWidth();
        this.clampOffsetX();
    }

    remapDrawingPoint(point) {
        if (!point || !point.time || !this.dataManager.data.length) return;
        const date = parseDateUTC(point.time);
        if (!date) return;
        const index = this.getIndexForDate(date);
        if (!Number.isFinite(index)) return;
        const slotWidth = this.getSlotWidth();
        const centerOffset = slotWidth > 0 ? this.getCandleWidth() / 2 / slotWidth : 0;
        point.x = index + centerOffset;
    }

    remapDrawingsToInterval() {
        this.lines.forEach(line => {
            if (!line) return;
            if (line.type === 'finite') {
                this.remapDrawingPoint(line.start);
                this.remapDrawingPoint(line.end);
            } else if (line.type === 'horizontal' || line.type === 'vertical') {
                this.remapDrawingPoint(line.point1);
            } else {
                this.remapDrawingPoint(line.point1);
                this.remapDrawingPoint(line.point2);
            }
        });
    }

    // Entry point for interval changes driven by the UI.
    //
    // The host gets first refusal: intervals it can fetch natively come back as a
    // fresh series, so switching back to a coarse interval restores that interval's
    // full history instead of re-aggregating whatever narrow window is loaded.
    // Returning null falls through to local aggregation, which is all a purely
    // derived interval (3D, 1W, 1M) needs.
    async requestInterval(interval) {
        const fetchData = this.options.onIntervalRequest;
        if (typeof fetchData === 'function') {
            const data = await fetchData(interval);
            if (Array.isArray(data) && data.length > 0) {
                return this.setData(data, interval);
            }
        }

        if (this.dataManager.canAggregateTo(interval)) {
            return this.setCandleInterval(interval);
        }

        return false;
    }

    setCandleInterval(interval) {
        const previousTimeRange = this.view.timeRange ? { ...this.view.timeRange } : null;
        this.lines.forEach(line => this.ensureDrawingTimes(line));
        const changed = this.dataManager.setInterval(interval);
        if (!changed) return false;

        this.remapDrawingsToInterval();

        this.setAutoScaleY(true);
        this.view.priceStep = null;

        if (previousTimeRange) {
            const startIndex = this.getIndexAtOrAfter(previousTimeRange.startDate);
            const endIndex = this.getIndexAtOrBefore(previousTimeRange.endDate);
            if (this.setVisibleIndexRange(startIndex, endIndex)) {
                this.view.timeRange = previousTimeRange;
                this.render();
                return true;
            }
        }

        this.scrollToLatest();
        this.render();
        return true;
    }

    zoomTimeAt(anchorX, zoomFactor) {
        const oldSlotWidth = this.getSlotWidth();
        const chartX = (anchorX - this.view.offsetX) / oldSlotWidth;
        // Stop where the candles stop shrinking, or zooming back in would first have
        // to undo steps that never showed.
        const minScale = this.getMinSlotWidth() / (this.options.candleWidth + CANDLE_SPACING);
        this.view.scaleX = Math.min(80, Math.max(minScale, this.view.scaleX * zoomFactor));
        const newSlotWidth = this.getSlotWidth();
        this.view.offsetX = anchorX - chartX * newSlotWidth;
        this.clearTimeRange();
    }

    zoomPriceAt(mouseY, chartHeight, zoomFactor) {
        const anchorPrice = yToPrice(mouseY, chartHeight, this.view, this.options.scaleType);
        this.setAutoScaleY(false);

        if (this.options.scaleType === 'logarithmic') {
            const anchorLog = Math.log10(anchorPrice);
            const minDistance = anchorLog - this.view.minLogPrice;
            const maxDistance = this.view.maxLogPrice - anchorLog;
            this.updateScaleRanges(
                Math.pow(10, anchorLog - minDistance / zoomFactor),
                Math.pow(10, anchorLog + maxDistance / zoomFactor)
            );
        } else {
            const minDistance = anchorPrice - this.view.minPrice;
            const maxDistance = this.view.maxPrice - anchorPrice;
            this.updateScaleRanges(
                anchorPrice - minDistance / zoomFactor,
                anchorPrice + maxDistance / zoomFactor
            );
        }
    }

    panPriceByPixels(deltaY, chartHeight) {
        if (!deltaY) return;
        this.setAutoScaleY(false);

        if (this.options.scaleType === 'logarithmic') {
            const logAtTop = Math.log10(yToPrice(0, chartHeight, this.view, this.options.scaleType));
            const logAtDelta = Math.log10(yToPrice(deltaY, chartHeight, this.view, this.options.scaleType));
            const logShift = logAtTop - logAtDelta;
            this.updateScaleRanges(
                Math.pow(10, this.view.minLogPrice + logShift),
                Math.pow(10, this.view.maxLogPrice + logShift)
            );
        } else {
            const priceShift = yToPrice(0, chartHeight, this.view, this.options.scaleType)
                - yToPrice(deltaY, chartHeight, this.view, this.options.scaleType);
            this.updateScaleRanges(
                this.view.minPrice + priceShift,
                this.view.maxPrice + priceShift
            );
        }
    }

    // Dragging a window edge fires the window's resize event and any host's
    // ResizeObserver in the same frame, and each used to re-measure and repaint
    // on the spot: every drawing redrawn twice a frame. Batch them into one
    // repaint on the next frame. Call resizeNow() where the canvas has to be
    // right before the code that follows runs.
    resize() {
        if (this.resizeFrame) return;
        this.resizeFrame = requestAnimationFrame(() => {
            this.resizeFrame = 0;
            this.resizeNow();
        });
    }

    resizeNow() {
        if (this.resizeFrame) {
            cancelAnimationFrame(this.resizeFrame);
            this.resizeFrame = 0;
        }
        const dpr = window.devicePixelRatio || 1;
        const bitmapWidth = Math.floor(this.canvas.offsetWidth * dpr);
        const bitmapHeight = Math.floor(this.canvas.offsetHeight * dpr);
        // Reassigning the size reallocates the bitmap even when it is unchanged.
        if (this.canvas.width !== bitmapWidth) this.canvas.width = bitmapWidth;
        if (this.canvas.height !== bitmapHeight) this.canvas.height = bitmapHeight;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.updateAxisMargin();
        if (this.view.timeRange) {
            const startIndex = this.getIndexAtOrAfter(this.view.timeRange.startDate);
            const endIndex = this.getIndexAtOrBefore(this.view.timeRange.endDate);
            this.setVisibleIndexRange(startIndex, endIndex);
        } else {
            this.clampOffsetX();
        }
        this.render();
    }

    getHorizontalBounds() {
        const width = this.canvas.offsetWidth;
        const chartWidth = width - AXIS_MARGIN;
        const lastIndex = this.dataManager.data.length - 1;
        const candleWidth = this.getCandleWidth();
        const slotWidth = this.getSlotWidth();
        const contentWidth = lastIndex * slotWidth + candleWidth;

        if (!this.dataManager.data.length) {
            return { minOffsetX: 0, maxOffsetX: 0 };
        }

        if (contentWidth <= chartWidth) {
            const offsetX = chartWidth - contentWidth;
            return { minOffsetX: offsetX, maxOffsetX: offsetX };
        }

        return {
            minOffsetX: chartWidth - contentWidth,
            maxOffsetX: 0,
        };
    }

    clampOffsetX() {
        const { minOffsetX, maxOffsetX } = this.getHorizontalBounds();
        this.view.offsetX = Math.min(maxOffsetX, Math.max(minOffsetX, this.view.offsetX));
    }

    // How far zooming out can squeeze a candle and its gap. A long series on a phone
    // (6000 days in 320px) needs less than the usual 0.1px to show all of it, so the
    // limit drops just far enough for the whole series to fit, and no further.
    getMinSlotWidth() {
        const count = this.dataManager.data.length;
        const availableWidth = Math.max(1, this.canvas.offsetWidth - AXIS_MARGIN - 24);
        return count ? Math.min(0.1, availableWidth / count) : 0.1;
    }

    getCandleWidth(scaleX = this.view.scaleX) {
        const width = this.options.candleWidth * scaleX;
        return width >= 0.08 ? width : Math.max(this.getMinSlotWidth() * 0.8, width);
    }

    getBarSpacing(scaleX = this.view.scaleX) {
        if (scaleX >= 1) return CANDLE_SPACING;
        const spacing = CANDLE_SPACING * scaleX;
        return spacing >= 0.02 ? spacing : Math.max(this.getMinSlotWidth() * 0.2, spacing);
    }

    getSlotWidth(scaleX = this.view.scaleX) {
        return this.getCandleWidth(scaleX) + this.getBarSpacing(scaleX);
    }

    getIndexAtOrAfter(dateStr) {
        const target = parseDateUTC(dateStr);
        if (!target) return -1;
        return this.dataManager.data.findIndex(candle => {
            const candleDate = parseDateUTC(candle.time);
            return candleDate && candleDate >= target;
        });
    }

    getIndexAtOrBefore(dateStr) {
        const target = parseDateUTC(dateStr);
        if (!target) return -1;
        for (let i = this.dataManager.data.length - 1; i >= 0; i--) {
            const candleDate = parseDateUTC(this.dataManager.data[i].time);
            if (candleDate && candleDate <= target) return i;
        }
        return -1;
    }

    getNearestIndex(dateStr) {
        const target = parseDateUTC(dateStr);
        if (!target || !this.dataManager.data.length) return -1;

        let nearestIndex = -1;
        let nearestDistance = Infinity;
        this.dataManager.data.forEach((candle, index) => {
            const candleDate = parseDateUTC(candle.time);
            if (!candleDate) return;
            const distance = Math.abs(candleDate.getTime() - target.getTime());
            if (distance < nearestDistance) {
                nearestDistance = distance;
                nearestIndex = index;
            }
        });
        return nearestIndex;
    }

    setVisibleIndexRange(startIndex, endIndex) {
        if (startIndex < 0 || endIndex < startIndex) return false;

        const width = this.canvas.offsetWidth;
        const availableWidth = Math.max(1, width - AXIS_MARGIN - 24);
        const candleCount = Math.max(1, endIndex - startIndex + 1);
        const slotWidth = availableWidth / candleCount;

        this.view.scaleX = Math.max(0.00001, slotWidth / (this.options.candleWidth + CANDLE_SPACING));
        const actualSlotWidth = this.getSlotWidth();
        this.view.offsetX = 12 - startIndex * actualSlotWidth;
        this.view.offsetY = 0;
        this.setAutoScaleY(true);
        this.clampOffsetX();
        return true;
    }

    setMonthRange(months, anchorDateStr) {
        const anchorDate = parseDateUTC(anchorDateStr);
        if (!anchorDate || months < 1) return false;

        const startDate = addMonthsClamped(anchorDate, -months);
        const startDateStr = toISODate(startDate);
        const endDateStr = toISODate(anchorDate);
        const startIndex = this.getIndexAtOrAfter(startDateStr);
        const endIndex = this.getIndexAtOrBefore(endDateStr);

        if (!this.setVisibleIndexRange(startIndex, endIndex)) return false;

        this.view.timeRange = {
            startDate: startDateStr,
            endDate: endDateStr,
            tickDates: generateMonthTicks(startDateStr, endDateStr),
        };
        this.render();
        return true;
    }

    setDateRange(startDateStr, endDateStr, tickDates = null) {
        const startIndex = this.getIndexAtOrAfter(startDateStr);
        const endIndex = this.getIndexAtOrBefore(endDateStr);
        if (!this.setVisibleIndexRange(startIndex, endIndex)) return false;

        this.view.timeRange = tickDates ? {
            startDate: startDateStr,
            endDate: endDateStr,
            tickDates,
        } : null;
        this.render();
        return true;
    }

    setAllRange() {
        if (!this.dataManager.data.length) return false;
        const startDate = this.dataManager.data[0].time;
        const endDate = this.dataManager.data[this.dataManager.data.length - 1].time;
        return this.setDateRange(startDate, endDate);
    }

    setQuickRange(rangeKey) {
        if (!this.dataManager.data.length) return false;
        const endDateStr = this.dataManager.data[this.dataManager.data.length - 1].time;
        const endDate = parseDateUTC(endDateStr);
        if (!endDate) return false;

        if (rangeKey === 'ALL') {
            return this.setAllRange();
        }

        let startDate;
        let tickDates = null;
        switch (rangeKey) {
            case '1D':
                startDate = new Date(endDate.getTime());
                break;
            case '5D':
                startDate = new Date(endDate.getTime());
                startDate.setUTCDate(startDate.getUTCDate() - 5);
                break;
            case '1M':
                startDate = addMonthsClamped(endDate, -1);
                break;
            case '3M':
                startDate = addMonthsClamped(endDate, -3);
                break;
            case '6M':
                startDate = addMonthsClamped(endDate, -6);
                break;
            case 'YTD':
                startDate = new Date(Date.UTC(endDate.getUTCFullYear(), 0, 1));
                break;
            case '1Y':
                startDate = addMonthsClamped(endDate, -12);
                break;
            case '5Y':
                startDate = addMonthsClamped(endDate, -60);
                break;
            default:
                return false;
        }

        const startDateStr = toISODate(startDate);
        if (['1M', '3M', '6M', '1Y', '5Y'].includes(rangeKey)) {
            tickDates = generateMonthTicks(startDateStr, endDateStr);
        }

        return this.setDateRange(startDateStr, endDateStr, tickDates);
    }

    clearTimeRange() {
        this.view.timeRange = null;
    }

    requestRender() {
        if (this.renderQueued) return;
        this.renderQueued = true;
        requestAnimationFrame(() => {
            this.renderQueued = false;
            this.render();
        });
    }

    formatPrice(price, defaultFormatter = null) {
        if (typeof this.options.priceFormatter === 'function') {
            return this.options.priceFormatter(price);
        }
        if (typeof defaultFormatter === 'function') return defaultFormatter(price);

        const absPrice = Math.abs(price);
        if (absPrice >= 1000) return price.toLocaleString('en-US', { maximumFractionDigits: 0 });
        if (absPrice >= 1) return price.toLocaleString('en-US', { maximumFractionDigits: 2 });
        return price.toLocaleString('en-US', { maximumFractionDigits: 6 });
    }

    formatPriceLabel(price) {
        return this.formatPrice(price);
    }

    formatOhlcValue(price) {
        if (!Number.isFinite(price)) return '--';
        return this.formatPrice(price, (value) => (
            Math.abs(value) >= 1000
                ? value.toLocaleString('en-US', { maximumFractionDigits: 0 })
                : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        ));
    }

    createOhlcSpan(className, text) {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        return span;
    }

    updateOhlcInfo(isDrawingTool) {
        if (!this.ohlcInfo) return;
        const candleIndex = Number.isInteger(this.crosshair?.candleIndex) ? this.crosshair.candleIndex : -1;
        const candle = this.dataManager.data[candleIndex];
        if (!this.showCrosshair || !this.crosshair || isDrawingTool || !candle) {
            this.ohlcInfo.hidden = true;
            this.ohlcInfo.replaceChildren();
            return;
        }

        const change = candle.close - candle.open;
        const changePercent = candle.open ? (change / candle.open) * 100 : 0;
        const direction = change >= 0 ? 'up' : 'down';
        const signedChange = `${change >= 0 ? '+' : ''}${this.formatOhlcValue(change)}`;
        const signedPercent = `${changePercent >= 0 ? '+' : ''}${changePercent.toFixed(2)}%`;
        const isCompact = this.isCompactViewport();

        this.ohlcInfo.replaceChildren(
            this.createOhlcSpan('ohlc-label', 'O'),
            this.createOhlcSpan(`ohlc-value ${direction}`, this.formatOhlcValue(candle.open)),
            this.createOhlcSpan('ohlc-label', 'H'),
            this.createOhlcSpan(`ohlc-value ${direction}`, this.formatOhlcValue(candle.high)),
            this.createOhlcSpan('ohlc-label', 'L'),
            this.createOhlcSpan(`ohlc-value ${direction}`, this.formatOhlcValue(candle.low)),
            this.createOhlcSpan('ohlc-label', 'C'),
            this.createOhlcSpan(`ohlc-value ${direction}`, this.formatOhlcValue(candle.close)),
            this.createOhlcSpan(`ohlc-change ${direction}`, `${signedChange} (${signedPercent})`),
        );
        this.ohlcInfo.classList.toggle('mobile-box', isCompact);
        if (isCompact) {
            this.ohlcInfo.style.width = 'max-content';
            this.ohlcInfo.style.maxWidth = 'none';
            this.ohlcInfo.style.display = 'flex';
            this.ohlcInfo.style.flexWrap = 'nowrap';
            Array.from(this.ohlcInfo.children).forEach((child) => {
                child.style.flex = '0 0 auto';
                child.style.whiteSpace = 'nowrap';
            });
            const containerWidth = this.canvas.parentElement?.clientWidth || this.canvas.offsetWidth;
            const clampedX = Math.max(10, Math.min(containerWidth - 10, this.crosshair.x));
            this.ohlcInfo.style.left = `${clampedX}px`;
        } else {
            this.ohlcInfo.style.left = '';
            this.ohlcInfo.style.width = '';
            this.ohlcInfo.style.maxWidth = '';
            this.ohlcInfo.style.display = '';
            this.ohlcInfo.style.flexWrap = '';
        }
        this.ohlcInfo.hidden = false;
        if (isCompact) {
            const containerWidth = this.canvas.parentElement?.clientWidth || this.canvas.offsetWidth;
            const halfWidth = this.ohlcInfo.offsetWidth / 2;
            const clampedX = Math.max(halfWidth + 10, Math.min(containerWidth - halfWidth - 10, this.crosshair.x));
            this.ohlcInfo.style.left = `${clampedX}px`;
        }
    }

    isCompactViewport() {
        const viewportWidth = window.innerWidth || this.canvas.offsetWidth;
        return Math.min(this.canvas.offsetWidth, viewportWidth) <= 720;
    }

    // On a phone the price axis is as wide as the prices on it need, not the fixed
    // width that has to hold the longest price of any coin. Digits are all measured
    // as zeros, so only a longer price changes the width, never a different one; and
    // it only grows until the series or the canvas width changes, so panning does
    // not make the plot twitch. render() passes the ticks and the lines on screen: a
    // line far off it has no label there, so it must not widen the axis.
    updateAxisMargin(priceTicks = [], axisLines = []) {
        const canvasWidth = this.canvas.offsetWidth;
        let margin = DEFAULT_AXIS_MARGIN;
        if (this.isCompactViewport()) {
            const { font, textX, endPad, alarmEndPad, minMargin } = AXIS_LABEL;
            const data = this.dataManager.data;
            const last = data[data.length - 1];
            let fit = this.axisFit;
            if (!fit || fit.canvasWidth !== canvasWidth) {
                fit = this.axisFit = { canvasWidth, margin: minMargin, measured: new Set(), first: null, length: 0, close: null };
            }
            this.ctx.save();
            const include = (label, isAlarm = false) => {
                const shape = label.replace(/[0-9]/g, '0');
                const key = isAlarm ? `alarm ${shape}` : shape;
                if (fit.measured.has(key)) return;
                fit.measured.add(key);
                this.ctx.font = font;
                const { width } = this.ctx.measureText(shape);
                fit.margin = Math.max(fit.margin, Math.ceil(textX + width + (isAlarm ? alarmEndPad : endPad)));
            };
            if (last && (fit.first !== data[0] || fit.length !== data.length || fit.close !== last.close)) {
                fit.first = data[0];
                fit.length = data.length;
                fit.close = last.close;
                // A formatter may drop trailing zeros, so one price can read shorter
                // than its neighbours. Recent candles show how long they really get.
                data.slice(-120).forEach(({ high, low, close }) => {
                    [high, low, close].forEach(price => include(this.formatPriceLabel(price)));
                });
            }
            priceTicks.forEach(({ label }) => include(label));
            axisLines.forEach(({ line }) => include(this.formatPriceLabel(line.point1.y), Boolean(line.alarm)));
            this.ctx.restore();
            margin = Math.min(DEFAULT_AXIS_MARGIN, fit.margin);
        } else {
            this.axisFit = null;
        }
        if (margin === AXIS_MARGIN) return false;
        // The plot's right edge moved: keep the same candles against it.
        this.view.offsetX += AXIS_MARGIN - margin;
        setAxisMargin(margin);
        return true;
    }

    getNicePriceStep(range, chartHeight) {
        const targetSpacing = this.isCompactViewport() ? 72 : 44;
        const targetTickCount = Math.max(2, Math.floor(chartHeight / targetSpacing));
        const rawStep = range / targetTickCount;
        const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-10))));
        const normalized = rawStep / magnitude;

        if (normalized <= 1) return magnitude;
        if (normalized <= 2) return 2 * magnitude;
        if (normalized <= 5) return 5 * magnitude;
        return 10 * magnitude;
    }

    getStablePriceStep(range, chartHeight) {
        const targetSpacing = this.isCompactViewport() ? 72 : 44;
        const targetTickCount = Math.max(2, Math.floor(chartHeight / targetSpacing));
        const currentStep = this.view.priceStep;
        if (currentStep) {
            const currentTickCount = range / currentStep;
            if (currentTickCount >= targetTickCount * 0.65 && currentTickCount <= targetTickCount * 1.45) {
                return currentStep;
            }
        }

        const nextStep = this.getNicePriceStep(range, chartHeight);
        this.view.priceStep = nextStep;
        return nextStep;
    }

    getLogPriceTicks(chartHeight) {
        const minPrice = Math.max(this.view.minPrice, 1e-10);
        const maxPrice = Math.max(this.view.maxPrice, minPrice * 1.0001);
        const logSpan = Math.log10(maxPrice) - Math.log10(minPrice);
        const ticks = [];

        if (logSpan < 0.35) {
            const step = this.getNicePriceStep(maxPrice - minPrice, chartHeight);
            const minTick = Math.ceil(minPrice / step) * step;
            for (let price = minTick; price <= maxPrice + step * 0.5; price += step) {
                const y = priceToY(price, chartHeight, this.view, this.options.scaleType);
                if (y >= -1 && y <= chartHeight + 1) {
                    ticks.push({ price, y, label: this.formatPriceLabel(price) });
                }
            }
            return ticks;
        }

        const minPower = Math.floor(Math.log10(minPrice));
        const maxPower = Math.ceil(Math.log10(maxPrice));
        const multipliers = [1, 2, 5];

        for (let power = minPower; power <= maxPower; power++) {
            multipliers.forEach((multiplier) => {
                const price = multiplier * Math.pow(10, power);
                if (price < minPrice || price > maxPrice) return;
                const y = priceToY(price, chartHeight, this.view, this.options.scaleType);
                if (y >= -1 && y <= chartHeight + 1) {
                    ticks.push({ price, y, label: this.formatPriceLabel(price) });
                }
            });
        }

        return ticks;
    }

    getPriceTicks(chartHeight) {
        if (this.options.scaleType === 'logarithmic') {
            return this.getLogPriceTicks(chartHeight);
        }

        const priceRange = Math.max(this.view.maxPrice - this.view.minPrice, 1e-10);
        const step = this.getStablePriceStep(priceRange, chartHeight);
        const minTick = Math.ceil(this.view.minPrice / step) * step;
        const ticks = [];

        for (let price = minTick; price <= this.view.maxPrice + step * 0.5; price += step) {
            const y = priceToY(price, chartHeight, this.view, this.options.scaleType);
            if (y >= -1 && y <= chartHeight + 1) {
                ticks.push({ price, y, label: this.formatPriceLabel(price) });
            }
        }

        return ticks;
    }

    getNearestIndexForDate(date) {
        let nearestIndex = -1;
        let nearestDistance = Infinity;

        this.dataManager.data.forEach((candle, index) => {
            const candleDate = parseDateUTC(candle.time);
            if (!candleDate) return;
            const distance = Math.abs(candleDate.getTime() - date.getTime());
            if (distance < nearestDistance) {
                nearestDistance = distance;
                nearestIndex = index;
            }
        });

        return nearestIndex;
    }

    getIntervalSpec() {
        return parseIntervalSpec(this.dataManager.interval);
    }

    // Candle times parsed once per data array, so the index<->date lookups below
    // never assume the series is contiguous. `data` is replaced wholesale by
    // setData()/setInterval(), so identity is enough to invalidate the cache.
    getCandleTimes() {
        const data = this.dataManager.data;
        const cached = this.candleTimeCache;
        if (cached && cached.source === data) return cached.times;

        const times = new Float64Array(data.length);
        for (let i = 0; i < data.length; i++) {
            const date = parseDateUTC(data[i].time);
            times[i] = date ? date.getTime() : NaN;
        }
        this.candleTimeCache = { source: data, times };
        return times;
    }

    getDateForIndex(index) {
        const data = this.dataManager.data;
        if (!data.length) return null;

        const times = this.getCandleTimes();
        if (index >= 0 && index < data.length) {
            const time = times[Math.round(index)];
            return Number.isFinite(time) ? new Date(time) : null;
        }

        // Off either end of the series there is no candle to read, so step away
        // from the nearest one at the nominal interval.
        const edge = index < 0 ? 0 : data.length - 1;
        const edgeTime = times[edge];
        if (!Number.isFinite(edgeTime)) return null;

        const spec = this.getIntervalSpec();
        if (spec.unit === 'M') {
            return addMonthsClamped(new Date(edgeTime), (index - edge) * spec.amount);
        }

        return new Date(edgeTime + (index - edge) * spec.ms);
    }

    getIndexForDate(date) {
        const data = this.dataManager.data;
        if (!date || !data.length) return -1;

        const times = this.getCandleTimes();
        const firstTime = times[0];
        const lastTime = times[data.length - 1];
        if (!Number.isFinite(firstTime) || !Number.isFinite(lastTime)) return -1;

        const target = date.getTime();
        const spec = this.getIntervalSpec();
        const stepsFrom = (fromTime) => {
            if (spec.unit === 'M') {
                const from = new Date(fromTime);
                const monthDelta = (date.getUTCFullYear() - from.getUTCFullYear()) * 12
                    + date.getUTCMonth()
                    - from.getUTCMonth();
                return Math.round(monthDelta / spec.amount);
            }
            return Math.round((target - fromTime) / spec.ms);
        };

        if (target <= firstTime) return stepsFrom(firstTime);
        if (target >= lastTime) return data.length - 1 + stepsFrom(lastTime);

        // Inside the series, resolve to the first candle at or after the target,
        // matching getIndexAtOrAfter(). Times are sorted, so binary search.
        let lo = 0;
        let hi = data.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (times[mid] < target) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    getCalendarTimeTicks(startIndex, endIndex, candleWidth, spacing, chartWidth) {
        const axisStartIndex = Math.max(0, startIndex);
        if (endIndex <= axisStartIndex) return [];

        const startDate = this.getDateForIndex(axisStartIndex);
        const endDate = this.getDateForIndex(endIndex - 1);
        if (!startDate || !endDate) return [];

        const ticks = [];
        let lastTickMonthKey = null;
        const addTick = (date, label, emphasis = false) => {
            const index = this.getIndexForDate(date);
            if (index < axisStartIndex || index >= endIndex) return;
            const x = index * (candleWidth + spacing) + this.view.offsetX;
            if (x < 0 || x > chartWidth) return;
            ticks.push({ x, label, emphasis });
        };

        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const formatDayLabel = (date) => {
            if (date.getUTCDate() === 1) return monthNames[date.getUTCMonth()];
            return String(date.getUTCDate());
        };
        const spanDays = Math.max(1, (endDate - startDate) / 86400000);
        const monthSpan = Math.max(
            1,
            (endDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12
                + endDate.getUTCMonth()
                - startDate.getUTCMonth()
                + 1
        );
        const minTimeLabelSpacing = this.isCompactViewport() ? 84 : 64;
        const maxTimeTicks = Math.max(2, Math.floor(chartWidth / minTimeLabelSpacing));

        // Sub-daily data spanning a few days needs time-of-day ticks; the day/month
        // branches below can only ever step one whole day at a time.
        const spec = this.getIntervalSpec();
        if (isSubDailySpec(spec) && spanDays <= 6) {
            const stepCandidates = [1, 2, 5, 15, 30, 60, 120, 240, 360, 720]
                .map(minutes => minutes * 60000)
                .filter(stepMs => stepMs >= spec.ms);
            const totalMs = Math.max(1, endDate - startDate);
            const stepMs = stepCandidates.find(candidate => Math.ceil(totalMs / candidate) <= maxTimeTicks)
                || DAY_MS;

            const cursor = new Date(Math.floor(startDate.getTime() / stepMs) * stepMs);
            let lastTickDayKey = null;
            while (cursor <= endDate) {
                const dayKey = toISODate(cursor);
                const isNewDay = dayKey !== lastTickDayKey && cursor.getUTCHours() === 0 && cursor.getUTCMinutes() === 0;
                const label = isNewDay
                    ? `${monthNames[cursor.getUTCMonth()]} ${cursor.getUTCDate()}`
                    : formatTimeOfDay(cursor);
                addTick(new Date(cursor), label, isNewDay);
                if (isNewDay) lastTickDayKey = dayKey;
                cursor.setTime(cursor.getTime() + stepMs);
            }

            return ticks;
        }

        if (spanDays > 120) {
            const monthIntervals = spanDays > 365 * 3
                ? [3, 6, 12, 24, 60]
                : [1, 2, 3, 6, 12];
            const monthInterval = monthIntervals.find(interval => Math.ceil(monthSpan / interval) <= maxTimeTicks) || 60;
            const startMonthIndex = startDate.getUTCFullYear() * 12 + startDate.getUTCMonth();
            const endMonthIndex = endDate.getUTCFullYear() * 12 + endDate.getUTCMonth();
            const firstTickMonth = Math.floor(startMonthIndex / monthInterval) * monthInterval;

            for (let monthIndex = firstTickMonth; monthIndex <= endMonthIndex + monthInterval; monthIndex += monthInterval) {
                const year = Math.floor(monthIndex / 12);
                const month = monthIndex % 12;
                const date = new Date(Date.UTC(year, month, 1));
                const isYear = month === 0;
                addTick(date, isYear ? String(year) : monthNames[month], isYear);
            }
        } else {
            const dayIntervals = spanDays > 45 ? [7, 14, 30] : [1, 2, 3, 5, 7, 14];
            const dayInterval = dayIntervals.find(interval => Math.ceil(spanDays / interval) <= maxTimeTicks) || 30;
            const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
            const dayRemainder = Math.floor((cursor - new Date(Date.UTC(1970, 0, 1))) / 86400000) % dayInterval;
            cursor.setUTCDate(cursor.getUTCDate() - dayRemainder);
            while (cursor <= endDate) {
                const monthKey = `${cursor.getUTCFullYear()}-${cursor.getUTCMonth()}`;
                const isNewMonth = monthKey !== lastTickMonthKey;
                const label = isNewMonth ? monthNames[cursor.getUTCMonth()] : formatDayLabel(cursor);
                addTick(new Date(cursor), label, isNewMonth);
                lastTickMonthKey = monthKey;
                cursor.setUTCDate(cursor.getUTCDate() + dayInterval);
            }
        }

        return ticks;
    }

    getTimeTicks(startIndex, endIndex, candleWidth, spacing, chartWidth) {
        const minSpacing = this.isCompactViewport() ? 74 : 54;
        const filterOverlaps = (ticks) => {
            const visible = ticks
                .filter(tick => tick.x >= 8 && tick.x <= chartWidth - 8)
                .sort((a, b) => a.x - b.x);
            const kept = [];
            visible.forEach((tick) => {
                const spacingScale = tick.emphasis ? 0.72 : 1;
                const tooClose = kept.some(existing => Math.abs(existing.x - tick.x) < minSpacing * spacingScale);
                if (!tooClose || tick.emphasis) {
                    for (let i = kept.length - 1; i >= 0; i--) {
                        if (tick.emphasis && !kept[i].emphasis && Math.abs(kept[i].x - tick.x) < minSpacing * spacingScale) {
                            kept.splice(i, 1);
                        }
                    }
                    kept.push(tick);
                    kept.sort((a, b) => a.x - b.x);
                }
            });
            return kept;
        };

        if (this.view.timeRange?.tickDates?.length) {
            return filterOverlaps(this.view.timeRange.tickDates.map((dateStr) => {
                const index = this.getIndexForDate(parseDateUTC(dateStr));
                const x = index * (candleWidth + spacing) + this.view.offsetX;
                return { x, label: formatDate(dateStr), emphasis: false };
            }).filter(({ x }, index) => {
                const dateIndex = this.getIndexForDate(parseDateUTC(this.view.timeRange.tickDates[index]));
                return dateIndex >= 0 && x >= 0 && x <= chartWidth;
            }));
        }

        return filterOverlaps(this.getCalendarTimeTicks(startIndex, endIndex, candleWidth, spacing, chartWidth));
    }

    getDrawablePriceTicks(priceTicks, chartHeight) {
        const minSpacing = this.isCompactViewport() ? 34 : 24;
        const sorted = [...priceTicks].sort((a, b) => a.y - b.y);
        const drawable = [];
        sorted.forEach((tick) => {
            if (tick.y < 14 || tick.y > chartHeight - 14) return;
            const last = drawable[drawable.length - 1];
            if (last && tick.y - last.y < minSpacing) return;
            drawable.push(tick);
        });
        return drawable;
    }

    // Where the last price and the horizontal lines put their labels on the axis.
    getAxisLabelYs(chartHeight) {
        const last = this.dataManager.data[this.dataManager.data.length - 1];
        const lastY = priceToY(last.close, chartHeight, this.view, this.options.scaleType);
        const size = this.isCompactViewport() ? AXIS_LABEL : AXIS_LABEL_WIDE;
        this.axisLabelPositions = placeAxisLabels(this.getAxisLines(chartHeight), lastY, chartHeight, size);
        return [...this.axisLabelPositions.values(), lastY];
    }

    // The horizontal lines, alarms included, that have a label on the axis now.
    getAxisLines(chartHeight) {
        return this.lines
            .filter(line => line?.type === 'horizontal' && line.point1 && !this.isLineHidden(line))
            .map(line => ({ line, y: priceToY(line.point1.y, chartHeight, this.view, this.options.scaleType) }))
            .filter(({ y }) => y >= 0 && y <= chartHeight);
    }

    renderLastPriceMarker(chartWidth, chartHeight) {
        const lastCandle = this.dataManager.data[this.dataManager.data.length - 1];
        if (!lastCandle) return;

        const y = priceToY(lastCandle.close, chartHeight, this.view, this.options.scaleType);
        if (y < 0 || y > chartHeight) return;

        const label = this.formatPriceLabel(lastCandle.close);
        const labelHeight = 24;
        const labelWidth = Math.max(70, this.ctx.measureText(label).width + 18);
        const markerY = Math.round(Math.max(1, Math.min(chartHeight - labelHeight - 1, y - labelHeight / 2)));

        this.ctx.save();
        this.ctx.strokeStyle = this.options.lastPriceColor;
        this.ctx.setLineDash([1, 3]);
        this.ctx.beginPath();
        this.ctx.moveTo(0, Math.round(y) + 0.5);
        this.ctx.lineTo(chartWidth, Math.round(y) + 0.5);
        this.ctx.stroke();
        this.ctx.setLineDash([]);

        if (this.isCompactViewport()) {
            drawAxisPill(this.ctx, label, y, chartWidth, chartHeight, {
                fill: this.options.lastPriceColor,
                text: this.options.axisLabelText,
            });
            this.ctx.restore();
            return;
        }

        this.ctx.fillStyle = this.options.lastPriceColor;
        this.ctx.strokeStyle = this.options.lastPriceColor;
        this.ctx.lineWidth = 1;
        this.ctx.beginPath();
        this.ctx.roundRect(chartWidth, markerY, labelWidth, labelHeight, 3);
        this.ctx.fill();
        this.ctx.stroke();

        this.ctx.fillStyle = this.options.axisLabelText;
        this.ctx.font = '400 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        this.ctx.textAlign = 'left';
        this.ctx.textBaseline = 'middle';
        this.ctx.fillText(label, chartWidth + 8, markerY + labelHeight / 2);
        this.ctx.restore();
    }

    getVisibleHighLowMarkers(startIndex, endIndex, chartHeight, chartWidth, candleWidth, spacing) {
        let highMarker = null;
        let lowMarker = null;
        const slotWidth = candleWidth + spacing;

        for (let index = startIndex; index < endIndex; index++) {
            const candle = this.dataManager.data[index];
            if (!candle) continue;

            if (!highMarker || candle.high > highMarker.price) {
                highMarker = { index, price: candle.high };
            }
            if (!lowMarker || candle.low < lowMarker.price) {
                lowMarker = { index, price: candle.low };
            }
        }

        return [highMarker, lowMarker].filter(Boolean).map((marker) => ({
            ...marker,
            x: marker.index * slotWidth + this.view.offsetX + candleWidth / 2,
            y: priceToY(marker.price, chartHeight, this.view, this.options.scaleType),
            label: this.formatPriceLabel(marker.price),
        })).filter(({ x, y }) => x >= 0 && x <= chartWidth && y >= 0 && y <= chartHeight);
    }

    renderHighLowMarkers(startIndex, endIndex, chartHeight, chartWidth, candleWidth, spacing) {
        const markers = this.getVisibleHighLowMarkers(startIndex, endIndex, chartHeight, chartWidth, candleWidth, spacing);
        if (!markers.length) return;

        this.ctx.save();
        this.ctx.strokeStyle = this.options.axisColor;
        this.ctx.fillStyle = this.options.axisColor;
        this.ctx.lineWidth = 1.5;
        this.ctx.font = '400 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        this.ctx.textBaseline = 'middle';

        markers.forEach(({ x, y, label }) => {
            const labelWidth = this.ctx.measureText(label).width;
            const gap = 6;
            const lineLength = 34;
            const canDrawLeft = x - lineLength - gap - labelWidth >= 6;
            const labelOnLeft = canDrawLeft || x + lineLength + gap + labelWidth > chartWidth - 6;
            const lineStartX = labelOnLeft ? x - lineLength : x;
            const lineEndX = labelOnLeft ? x : x + lineLength;
            const labelX = labelOnLeft ? lineStartX - gap : lineEndX + gap;

            this.ctx.beginPath();
            this.ctx.moveTo(Math.round(lineStartX) + 0.5, Math.round(y) + 0.5);
            this.ctx.lineTo(Math.round(lineEndX) + 0.5, Math.round(y) + 0.5);
            this.ctx.stroke();

            this.ctx.textAlign = labelOnLeft ? 'right' : 'left';
            this.ctx.fillText(label, labelX, y);
        });

        this.ctx.restore();
    }

    render() {
        this.saveDrawings();
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.fillStyle = this.options.background;
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        if (!this.dataManager.data.length) {
            this.updateOhlcInfo(false);
            return;
        }

        const width = this.canvas.offsetWidth;
        const height = this.canvas.offsetHeight;
        const chartHeight = height - TIME_AXIS_HEIGHT;
        const priceTicks = this.getPriceTicks(chartHeight);
        if (this.updateAxisMargin(priceTicks, this.getAxisLines(chartHeight))) this.clampOffsetX();
        const chartWidth = width - AXIS_MARGIN;
        const candleWidth = this.getCandleWidth();
        const spacing = this.getBarSpacing();

        const visibleStartIndex = Math.floor(-this.view.offsetX / (candleWidth + spacing));
        const visibleEndIndex = Math.ceil((chartWidth - this.view.offsetX) / (candleWidth + spacing));
        const startIndex = Math.max(0, visibleStartIndex);
        const endIndex = Math.min(this.dataManager.data.length, visibleEndIndex);
        const visibleData = this.dataManager.data.slice(startIndex, endIndex);

        // Compute price range for rendering (not labels)
        if (visibleData.length && this.view.autoScaleY) {
            const prices = visibleData.flatMap(d => [d.high, d.low]);
            const minPrice = Math.min(...prices);
            const maxPrice = Math.max(...prices);
            if (this.options.scaleType === 'logarithmic') {
                const safeMinPrice = Math.max(minPrice, 1e-10);
                const safeMaxPrice = Math.max(maxPrice, safeMinPrice * 1.0001);
                const minLogPrice = Math.log10(safeMinPrice);
                const maxLogPrice = Math.log10(safeMaxPrice);
                const logRange = Math.max(maxLogPrice - minLogPrice, 1e-4);
                const topPadding = Math.min(logRange * 0.1, 0.12);
                const bottomPadding = Math.min(logRange * 0.22, 0.18);
                this.updateScaleRanges(
                    Math.pow(10, minLogPrice - bottomPadding),
                    Math.pow(10, maxLogPrice + topPadding)
                );
            } else {
                const range = maxPrice - minPrice;
                const topPadding = range * 0.1 || 0.01;
                const bottomPadding = range * 0.22 || 0.01;
                this.updateScaleRanges(minPrice - bottomPadding, maxPrice + topPadding);
            }
        } else {
            if (!this.dataManager.data.length) {
                this.updateScaleRanges(1e-10, 100);
            }
        }

        const timeTicks = this.getTimeTicks(visibleStartIndex, visibleEndIndex, candleWidth, spacing, chartWidth);
        const isDrawingTool = this.isDrawingLine || this.isDrawingInfiniteLine || this.isDrawingHorizontalLine || this.isDrawingVerticalLine || this.isDrawingFibonacci || this.isDrawingMeasure || this.drawingShape || this.isDrawingAlarm;

        this.canvas.parentElement?.classList.toggle('drawing-mode', isDrawingTool);
        this.canvas.parentElement?.classList.toggle('line-selected-mode', this.selectedLineIndex !== -1);
        this.canvas.parentElement?.classList.toggle('line-dragging-mode', this.isMovingLine || !!this.activeLineHandle);

        renderGrid(this.ctx, this.options, this.dataManager.data, this.view, width, height, candleWidth, spacing, priceTicks, timeTicks);
        this.ctx.save();
        this.ctx.beginPath();
        this.ctx.rect(0, 0, chartWidth, chartHeight);
        this.ctx.clip();
        const bollingerPoints = getBollingerPoints(this.bollinger, this.dataManager.data, this.view, width, height, candleWidth, spacing, this.options.scaleType);
        renderBollingerFill(this.ctx, this.bollinger, bollingerPoints);
        // Under everything else: a heatmap is the backdrop.
        this.priceBandsLayout = renderPriceBands(this.ctx, this.priceBands, this, chartWidth, chartHeight);
        // Under the candles: the bars sit where the latest candles are drawn.
        this.priceProfileLayout = renderPriceProfile(this.ctx, this.priceProfile, this.view, chartWidth, chartHeight, this.options.scaleType, this.priceProfileHover);
        renderLines(this.ctx, this.lines, this.selectedLineIndex, this, width, height, candleWidth, spacing, 'under');
        renderCandles(this.ctx, this.options, this.dataManager.data, this.view, width, height, candleWidth, spacing);
        renderBollingerLines(this.ctx, this.bollinger, bollingerPoints);
        renderIndicators(this.ctx, this.movingAverages, this.dataManager.data, this.view, width, height, candleWidth, spacing, this.options.scaleType);
        this.renderHighLowMarkers(startIndex, endIndex, chartHeight, chartWidth, candleWidth, spacing);
        renderLines(this.ctx, this.lines, this.selectedLineIndex, this, width, height, candleWidth, spacing, 'over');
        renderDrawingFeedback(this.ctx, this, width, height, candleWidth, spacing);
        renderCrosshair(this.ctx, this.crosshair, this.showCrosshair, isDrawingTool, false, this.options, this.dataManager.data, this.view, width, height, candleWidth, spacing);
        this.ctx.restore();

        this.ctx.fillStyle = this.options.axisColor;
        const isCompact = this.isCompactViewport();
        const tickX = chartWidth + (isCompact ? AXIS_LABEL.textX : 8);
        this.ctx.font = isCompact ? AXIS_LABEL.font : '400 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        this.ctx.textAlign = 'left';
        this.ctx.textBaseline = 'middle';

        // A tick half under a label would show cut in two: leave it out instead.
        const { tickClearance } = isCompact ? AXIS_LABEL : AXIS_LABEL_WIDE;
        this.axisLabelYs = this.getAxisLabelYs(chartHeight);
        this.getDrawablePriceTicks(priceTicks, chartHeight).forEach(({ y, label }) => {
            if (this.axisLabelYs.some(labelY => Math.abs(labelY - y) < tickClearance)) return;
            this.ctx.fillText(label, tickX, y);
        });

        const timeAxisCenterY = chartHeight + TIME_AXIS_HEIGHT / 2;
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';
        timeTicks.forEach(({ x, label, emphasis }) => {
            const fontSize = this.isCompactViewport() ? 11 : 12;
            this.ctx.font = `${emphasis ? '700' : '400'} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
            this.ctx.fillText(label, x, timeAxisCenterY);
        });

        // The last price goes over the labels of lines and alarms: zoomed far out, two
        // alarms close to it would otherwise hide it. Only the crosshair is above it.
        renderLineAxisLabels(this.ctx, this.lines, this, width, height, candleWidth, spacing);
        this.renderLastPriceMarker(chartWidth, chartHeight);
        renderCrosshairAxisLabels(this.ctx, this.crosshair, this.showCrosshair, isDrawingTool, false, this.options, this.dataManager.data, this.view, width, height, candleWidth, spacing, this);
        this.updateOhlcInfo(isDrawingTool);
    }
}
