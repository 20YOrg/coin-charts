import test from 'node:test';
import assert from 'node:assert/strict';

import { isDrawingOffscreen } from '../src/js/rendering.js';

// 800 x 500 plot, 10px per bar, prices 0..1000 (y = 0 at the top).
const chart = { view: { offsetX: 0, offsetY: 0, scaleY: 1, minPrice: 0, maxPrice: 1000 }, options: { scaleType: 'linear' } };
const off = (line) => isDrawingOffscreen(chart, line, 800, 500, 10);
const seg = (type, x1, y1, x2, y2) => (type === 'finite'
    ? { type, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } }
    : { type, point1: { x: x1, y: y1 }, point2: { x: x2, y: y2 } });

test('drawings far left or right of the view are skipped', () => {
    for (const type of ['finite', 'rectangle', 'ellipse', 'measure']) {
        assert.equal(off(seg(type, -200, 500, -150, 600)), true, `${type} left`);
        assert.equal(off(seg(type, 200, 500, 250, 600)), true, `${type} right`);
        assert.equal(off(seg(type, 10, 500, 20, 600)), false, `${type} in view`);
        assert.equal(off(seg(type, -200, 500, 200, 600)), false, `${type} spanning the view`);
    }
    assert.equal(off({ type: 'vertical', point1: { x: -200, y: 1 } }), true);
    assert.equal(off({ type: 'vertical', point1: { x: 40, y: 1 } }), false);
});

test('a drawing just past the edge is kept, for its text hanging into view', () => {
    assert.equal(off(seg('finite', -20, 500, -10, 600)), false);
    assert.equal(off(seg('finite', 85, 500, 90, 600)), false);
});

test('drawings far above or below the price range are skipped', () => {
    assert.equal(off(seg('rectangle', 10, 5000, 20, 6000)), true);
    assert.equal(off(seg('finite', 10, -5000, 20, -4000)), true);
    assert.equal(off(seg('finite', 10, -5000, 20, 6000)), false, 'crossing the view');
});

test('lines that run across the chart are never skipped', () => {
    assert.equal(off(seg('infinite', -200, 500, -150, 600)), false);
    assert.equal(off({ type: 'horizontal', point1: { x: -500, y: 5000 } }), false);
    // Fibonacci levels run right from the leftmost anchor.
    assert.equal(off(seg('fibonacci', -200, 500, -150, 600)), false);
    assert.equal(off(seg('fibonacci', 200, 500, 250, 600)), true);
});
