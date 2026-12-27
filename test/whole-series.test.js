import test from 'node:test';
import assert from 'node:assert/strict';
import { Chart } from '../src/js/chart.js';
import { AXIS_MARGIN } from '../src/js/utils.js';
import { mergeCrowdedCandles } from '../src/js/rendering.js';

function makeChart(count, width) {
    return Object.assign(Object.create(Chart.prototype), {
        canvas: { offsetWidth: width },
        dataManager: { data: Array.from({ length: count }, () => ({})) },
        options: { candleWidth: 10 },
        view: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 },
    });
}

function edges(chart) {
    const { offsetX } = chart.view;
    const count = chart.dataManager.data.length;
    return { left: offsetX, right: offsetX + (count - 1) * chart.getSlotWidth() + chart.getCandleWidth() };
}

for (const [count, width] of [[6011, 375], [20000, 375], [6011, 1200], [200, 375]]) {
    test(`all ${count} candles fit in a ${width}px chart`, () => {
        const chart = makeChart(count, width);
        assert.ok(chart.setVisibleIndexRange(0, count - 1));
        const { left, right } = edges(chart);
        assert.ok(left >= 0, `left edge ${left}`);
        assert.ok(right <= width - AXIS_MARGIN + 1e-6, `right edge ${right}`);
    });
}

test('zooming out stops once a long series fits, and short ones keep the old limit', () => {
    const long = makeChart(6011, 375);
    long.view.scaleX = 0.0008;
    const { left, right } = edges(long);
    assert.ok(right - left > (375 - AXIS_MARGIN) * 0.85, 'not squeezed into a corner');
    assert.equal(makeChart(1000, 375).getMinSlotWidth(), 0.1);
});

test('zooming in answers at once after zooming all the way out', () => {
    const chart = makeChart(6011, 375);
    chart.clearTimeRange = () => {};
    chart.zoomTimeAt(300, 1e-6);
    const out = chart.getSlotWidth();
    chart.zoomTimeAt(300, 1.5);
    assert.ok(chart.getSlotWidth() > out * 1.4);
});

test('merged candles keep every high and low, and do not reshuffle while panning', () => {
    const data = Array.from({ length: 23 }, (_, i) => ({ open: i, close: i + 1, high: i === 7 ? 99 : i + 2, low: i === 12 ? -5 : i }));
    const merged = mergeCrowdedCandles(data, 0, 23, 0.05);
    assert.equal(merged.length, 5);
    assert.equal(Math.max(...merged.map(c => c.high)), 99);
    assert.equal(Math.min(...merged.map(c => c.low)), -5);
    assert.equal(merged.at(-1).close, 23);
    assert.deepEqual(mergeCrowdedCandles(data, 3, 23, 0.05).slice(1), merged.slice(1));
    assert.equal(mergeCrowdedCandles(data, 0, 23, 0.2).length, 23);
});
