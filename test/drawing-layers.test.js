import test from 'node:test';
import assert from 'node:assert/strict';

import { isPickedDrawing } from '../src/js/rendering.js';
import { normalizeDrawing } from '../src/js/utils.js';

const finite = (groupId) => ({ type: 'finite', start: { x: 0, y: 100 }, end: { x: 10, y: 120 }, ...(groupId ? { groupId } : {}) });

test('normalizeDrawing keeps a drawing group', () => {
    assert.equal(normalizeDrawing(finite('g1')).groupId, 'g1');
    assert.equal('groupId' in normalizeDrawing(finite()), false);
});

test('clicking a drawing picks out its whole group; hovering picks nothing', () => {
    const chart = {
        lines: [finite('g1'), finite('g1'), finite('g1'), finite(), finite('g2')],
        selectedLineIndex: -1,
        hoveredLineIndex: 1,
        editingLineTextIndex: -1,
    };
    const picked = () => chart.lines.map((_, i) => isPickedDrawing(chart, i));
    assert.deepEqual(picked(), [true, true, true, true, true]);
    chart.selectedLineIndex = 1;
    assert.deepEqual(picked(), [true, true, true, false, false]);
    chart.selectedLineIndex = 3;
    assert.deepEqual(picked(), [false, false, false, true, false]);
});

test('existing copies of one sloped line are grouped on load', async () => {
    const { groupParallelDrawings } = await import('../src/js/utils.js');
    const seg = (y1, y2, d1 = '2026-01-01', d2 = '2026-01-11', type = 'finite') => (type === 'finite'
        ? { type, scaleType: 'linear', start: { x: 0, y: y1, time: d1 }, end: { x: 10, y: y2, time: d2 } }
        : { type, scaleType: 'linear', point1: { x: 0, y: y1, time: d1 }, point2: { x: 10, y: y2, time: d2 } });
    let n = 0;
    const lines = [
        seg(100, 120),                              // channel, slope 2/day
        seg(90.5, 110.5),                           // pasted copy shifted down
        seg(130, 150, '2026-02-01', '2026-02-11'),  // pasted copy dragged later
        seg(100, 121),                              // hand-drawn, slope differs
        seg(100, 100), seg(80, 80),                 // flat lines: never grouped
        seg(100, 120, '2026-01-01', '2026-01-11', 'infinite'), // other type
        { ...seg(1, 2), groupId: 'kept' },
        { type: 'horizontal', point1: { x: 0, y: 5 } },
    ];
    assert.equal(groupParallelDrawings(lines, () => `g${++n}`), 3);
    assert.deepEqual(lines.map(l => l.groupId ?? null), ['g1', 'g1', 'g1', null, null, null, null, 'kept', null]);
    assert.equal(groupParallelDrawings(lines, () => `g${++n}`), 0, 'idempotent');
});

test('shift-clicked drawings stay selected with the one they were added to', async () => {
    const { getSelectedLines } = await import('../src/js/rendering.js');
    const lines = [finite(), finite(), finite('g1'), finite('g1'), finite()];
    const chart = { lines, selectedLineIndex: 0, multiSelection: { primary: lines[0], extras: [lines[1], lines[2]] } };
    assert.deepEqual(getSelectedLines(chart), [lines[0], lines[1], lines[2]]);
    // Picked: the selection plus the rest of any group in it.
    assert.deepEqual(lines.map((_, i) => isPickedDrawing(chart, i)), [true, true, true, true, false]);
    // Deleted drawings drop out of the selection.
    chart.lines = [lines[0], lines[2], lines[3], lines[4]];
    assert.deepEqual(getSelectedLines(chart), [lines[0], lines[2]]);
    // Selecting something else, or nothing, drops the extras.
    chart.selectedLineIndex = 3;
    assert.deepEqual(getSelectedLines(chart), [lines[4]]);
    chart.selectedLineIndex = -1;
    assert.deepEqual(getSelectedLines(chart), []);
});
