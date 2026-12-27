import test from 'node:test';
import assert from 'node:assert/strict';
import { Chart } from '../src/js/chart.js';
import * as utils from '../src/js/utils.js';

const { DEFAULT_AXIS_MARGIN, setAxisMargin } = utils;

// 6px a character, so widths can be worked out by hand.
function makeChart({ prices, width = 375, lines = [], format = String }) {
    globalThis.window = { innerWidth: width };
    setAxisMargin(DEFAULT_AXIS_MARGIN);
    const chart = Object.create(Chart.prototype);
    const ctx = { save() {}, restore() {}, font: '', measureText: text => ({ width: text.length * 6 }) };
    return Object.assign(chart, {
        canvas: { offsetWidth: width }, ctx, lines, axisFit: null, view: { offsetX: 0 },
        options: {}, formatPriceLabel: format,
        dataManager: { data: prices.map(p => ({ high: p, low: p, close: p })) },
    });
}

test('a phone axis is only as wide as its prices, and a wide screen keeps the default', () => {
    makeChart({ prices: [123456] }).updateAxisMargin();
    assert.equal(utils.AXIS_MARGIN, 6 + 36 + 3);
    makeChart({ prices: [123456], width: 1200 }).updateAxisMargin();
    assert.equal(utils.AXIS_MARGIN, DEFAULT_AXIS_MARGIN);
});

test('the axis stays draggable for short prices and never passes the default', () => {
    makeChart({ prices: [5] }).updateAxisMargin();
    assert.equal(utils.AXIS_MARGIN, 44);
    makeChart({ prices: [1], format: () => '0.0000000012345' }).updateAxisMargin();
    assert.equal(utils.AXIS_MARGIN, DEFAULT_AXIS_MARGIN);
});

test('new digits leave the width alone, longer prices grow it and shift the plot with it', () => {
    const chart = makeChart({ prices: [123456] });
    chart.updateAxisMargin();
    const { offsetX } = chart.view;
    assert.equal(offsetX, DEFAULT_AXIS_MARGIN - 45, 'the last candle stays on the right edge');
    assert.equal(chart.updateAxisMargin([{ label: '999999' }]), false);
    assert.equal(chart.updateAxisMargin([{ label: '1234567' }]), true);
    assert.equal(utils.AXIS_MARGIN, 51);
    assert.equal(chart.view.offsetX, offsetX - 6);
    assert.equal(chart.updateAxisMargin([]), false, 'panning back does not shrink it');
});

test('an alarm on screen leaves room for its arrow, one off screen changes nothing', () => {
    const alarm = y => ({ type: 'horizontal', point1: { y }, alarm: { direction: 'above' } });
    const chart = makeChart({ prices: [100, 200], lines: [alarm(150), alarm(1234567)] });
    Object.assign(chart, {
        view: { offsetX: 0, offsetY: 0, scaleY: 1, minPrice: 100, maxPrice: 200 },
        options: { scaleType: 'linear' },
        isLineHidden: () => false,
        formatPriceLabel: price => (price > 1000 ? String(price) : `${price}.00`),
    });
    const visible = chart.getAxisLines(400);
    assert.deepEqual(visible.map(({ line }) => line.point1.y), [150]);
    chart.updateAxisMargin([], visible);
    assert.equal(utils.AXIS_MARGIN, 6 + 36 + 13);
});
