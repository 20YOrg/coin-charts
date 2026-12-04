import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutPriceBands, bandColor, bandShade, hitPriceBands, DEFAULT_BAND_COLORS } from '../src/js/bands.js';

const toX = ms => ms / 1000;          // one pixel a second
const toY = price => 1000 - price;    // one pixel a dollar

test('an open band runs to the right edge', () => {
    const placed = layoutPriceBands([{ start: 100000, end: null, low: 100, high: 110, value: 1 }], toX, toY, 0, 800, 1000);
    assert.equal(placed[0].x1, 100);
    assert.equal(placed[0].x2, 800);
});

test('bands off screen are dropped and partly visible ones clipped', () => {
    const placed = layoutPriceBands([
        { start: -50000, end: 20000, low: 100, high: 110, value: 1 },
        { start: 900000, end: 990000, low: 100, high: 110, value: 1 },
        { start: 0, end: 10000, low: 5000, high: 5010, value: 1 },
    ], toX, toY, 0, 800, 1000);
    assert.equal(placed.length, 1);
    assert.equal(placed[0].x1, 0);
    assert.equal(placed[0].x2, 20);
});

test('colour ramp ends on the first and last colours', () => {
    assert.equal(bandColor(0), 'rgb(46, 16, 101)');
    assert.equal(bandColor(1), 'rgb(254, 243, 199)');
    assert.equal(bandColor(2), bandColor(1));
    assert.equal(DEFAULT_BAND_COLORS.length, 6);
});

test('shade is the square root of the share of the max', () => {
    assert.equal(bandShade(25, 100), 0.5);
    assert.equal(bandShade(0, 0), 0);
});

test('hit test prefers the larger of overlapping bands', () => {
    const placed = layoutPriceBands([
        { start: 0, end: 100000, low: 100, high: 110, value: 1 },
        { start: 0, end: 100000, low: 105, high: 112, value: 9 },
    ], toX, toY, 0, 800, 1000);
    assert.equal(hitPriceBands({ placed }, 50, 893).value, 9);
    assert.equal(hitPriceBands({ placed }, 150, 893), null);
});

test('hit test takes the nearest line within a few px', () => {
    const placed = layoutPriceBands([{ start: 0, end: 100000, low: 100, high: 110, value: 1 }], toX, toY, 0, 800, 1000);
    assert.equal(hitPriceBands({ placed }, 50, 900).value, 1);
    assert.equal(hitPriceBands({ placed }, 50, 910), null);
});
