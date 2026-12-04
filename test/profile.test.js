import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutPriceProfile, cumulativeCurves, hitPriceProfile } from '../src/js/profile.js';

// y = 1000 - price: higher prices higher up, one pixel per dollar.
const toY = price => 1000 - price;

test('wide bands keep a row each', () => {
    const rows = layoutPriceProfile([
        { low: 100, high: 110, below: 5, above: 0, count: 1 },
        { low: 110, high: 120, below: 0, above: 7, count: 2 },
    ], toY, 1000);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => [r.top, r.bottom, r.below, r.above]), [[880, 890, 0, 7], [890, 900, 5, 0]]);
});

test('thin bands merge into rows of the minimum height', () => {
    const bins = [];
    for (let p = 100; p < 106; p += 1) bins.push({ low: p, high: p + 1, below: 1, above: 0, count: 1 });
    const rows = layoutPriceProfile(bins, toY, 1000, 3);
    assert.equal(rows.reduce((s, r) => s + r.below, 0), 6);
    assert.ok(rows.every(r => r.bottom - r.top === 3));
    assert.equal(rows.reduce((s, r) => s + r.count, 0), 6);
});

test('bands off screen are dropped', () => {
    const rows = layoutPriceProfile([{ low: 2000, high: 2010, below: 1, above: 0, count: 1 }], toY, 1000);
    assert.equal(rows.length, 0);
});

test('cumulative totals run outward from the reference price', () => {
    const rows = layoutPriceProfile([
        { low: 80, high: 90, below: 3, above: 0, count: 1 },
        { low: 90, high: 100, below: 2, above: 0, count: 1 },
        { low: 100, high: 110, below: 0, above: 4, count: 1 },
        { low: 110, high: 120, below: 0, above: 1, count: 1 },
    ], toY, 1000);
    const { up, down } = cumulativeCurves(rows, toY(100));
    assert.deepEqual(up.map(p => p.total), [4, 5]);
    assert.deepEqual(down.map(p => p.total), [2, 5]);
});

test('hit test covers the full bar width, nothing left of it', () => {
    const rows = layoutPriceProfile([{ low: 100, high: 110, below: 1, above: 0, count: 1 }], toY, 1000);
    const layout = { rows, right: 500, maxWidth: 100 };
    assert.equal(hitPriceProfile(layout, 450, 895), rows[0]);
    assert.equal(hitPriceProfile(layout, 390, 895), null);
    // Just off a row still finds it; well off it doesn't.
    assert.equal(hitPriceProfile(layout, 450, 905), rows[0]);
    assert.equal(hitPriceProfile(layout, 450, 910), null);
});

test('a thin-row minimum merges bands into taller rows', () => {
    const bins = [100, 110, 120, 130].map(low => ({ low, high: low + 10, below: 1, above: 0, count: 1 }));
    assert.equal(layoutPriceProfile(bins, toY, 1000, 4).length, 4);
    assert.ok(layoutPriceProfile(bins, toY, 1000, 24).length <= 2);
});

test('pale amounts merge with their rows and count toward the totals', () => {
    const rows = layoutPriceProfile([
        { low: 100, high: 110, below: 1, above: 0, belowLight: 4, count: 3 },
        { low: 110, high: 120, below: 0, above: 2, aboveLight: 1, count: 2 },
    ], toY, 1000);
    assert.equal(rows.find(r => r.low === 100).belowLight, 4);
    const { up, down } = cumulativeCurves(rows, toY(110));
    assert.deepEqual(up.map(p => p.total), [3]);
    assert.deepEqual(down.map(p => p.total), [5]);
});
