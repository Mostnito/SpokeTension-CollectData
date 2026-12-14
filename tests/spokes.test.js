import test from 'node:test';
import assert from 'node:assert/strict';
import { getSpokeLabels, isSpokeLabelForWheel } from '../src/lib/spokes.js';

test('front labels expose ten left spokes followed by ten right spokes in canonical order', () => {
  assert.deepEqual(getSpokeLabels('front'), [
    'FL-01', 'FL-02', 'FL-03', 'FL-04', 'FL-05', 'FL-06', 'FL-07', 'FL-08', 'FL-09', 'FL-10',
    'FR-01', 'FR-02', 'FR-03', 'FR-04', 'FR-05', 'FR-06', 'FR-07', 'FR-08', 'FR-09', 'FR-10',
  ]);
});

test('rear labels expose sixteen spokes on each side and enforce their correct wheel', () => {
  const labels = getSpokeLabels('rear');
  assert.equal(labels.length, 32);
  assert.equal(new Set(labels).size, 32);
  assert.deepEqual([labels[0], labels[15], labels[16], labels.at(-1)], ['BL-01', 'BL-16', 'BR-01', 'BR-16']);
  for (const label of ['BL-01', 'BL-08', 'BL-16', 'BR-01', 'BR-08', 'BR-16']) {
    assert.equal(isSpokeLabelForWheel(label, 'rear'), true);
    assert.equal(isSpokeLabelForWheel(label, 'front'), false);
  }
  for (const label of ['FL-01', 'FL-10', 'FR-01', 'FR-10']) {
    assert.equal(isSpokeLabelForWheel(label, 'front'), true);
    assert.equal(isSpokeLabelForWheel(label, 'rear'), false);
  }
});

test('validation rejects out-of-range, malformed, noncanonical and unknown wheel labels', () => {
  for (const label of ['', 'FL-00', 'FL-11', 'FR-11', 'BL-00', 'BL-17', 'BR-17',
    'FL-1', 'FL-001', 'fl-01', 'FL01', 'FL--01', 'FL–01', ' FL-01', 'FL-01 ',
    'BL-1', 'br-16', null, undefined, 1, ['FL-01']]) {
    assert.equal(isSpokeLabelForWheel(label, 'front'), false, String(label));
    assert.equal(isSpokeLabelForWheel(label, 'rear'), false, String(label));
  }
  for (const wheel of ['', 'unknown', 'Front', '__proto__', null, undefined]) {
    assert.deepEqual(getSpokeLabels(wheel), []);
    assert.equal(isSpokeLabelForWheel('FL-01', wheel), false);
  }
});

test('changing a returned label list cannot corrupt later dropdowns or validation', () => {
  const labels = getSpokeLabels('front');
  labels.splice(0, labels.length, 'BL-17');
  assert.equal(getSpokeLabels('front')[0], 'FL-01');
  assert.equal(isSpokeLabelForWheel('FL-01', 'front'), true);
  assert.equal(isSpokeLabelForWheel('BL-17', 'front'), false);
});
