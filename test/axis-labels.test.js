import test from 'node:test';
import assert from 'node:assert/strict';
import { placeAxisLabels } from '../src/js/rendering.js';

// Labels are 20 high, so two of them need 22 between their middles.
const place = (axisLines, lastY, height = 400) => {
    const positions = placeAxisLabels(axisLines, lastY, height, { height: 20 });
    return axisLines.map(({ line }) => positions.get(line));
};
const alarm = (y, direction = 'above') => ({ y, line: { alarm: { direction } } });
const line = y => ({ y, line: {} });

test('alarms with room stay on their lines', () => {
    assert.deepEqual(place([alarm(100), alarm(300)], 200), [100, 300]);
});

test('alarms crowding the last price move away from it, each to its own side', () => {
    assert.deepEqual(place([alarm(192), alarm(212)], 200), [178, 222]);
});

test('several alarms on one side stack in price order', () => {
    assert.deepEqual(place([alarm(185), alarm(195), alarm(190)], 200), [134, 178, 156]);
});

test('an alarm at the last price goes to the side it waits for', () => {
    assert.deepEqual(place([alarm(200, 'above')], 200), [178]);
    assert.deepEqual(place([alarm(200, 'below')], 200), [222]);
});

test('plain lines make room as well, so prices stay in order', () => {
    assert.deepEqual(place([alarm(195), line(175)], 200), [178, 156]);
    assert.deepEqual(place([line(225), alarm(210)], 200), [244, 222]);
});

test('without room a label stays on the chart, at its own line', () => {
    assert.deepEqual(place([alarm(12)], 20), [12]);
    assert.deepEqual(place([alarm(2)], 200), [11]);
});

test('a label never strays more than three labels from its line', () => {
    const alarms = Array.from({ length: 12 }, () => alarm(199));
    place(alarms, 200).forEach(y => assert.ok(Math.abs(y - 199) <= 66));
});

test('a last price off the chart takes no room', () => {
    assert.deepEqual(place([alarm(15), alarm(20)], -30), [15, 37]);
});
