import test from 'node:test';
import assert from 'node:assert/strict';
import { filterRecordings, UNKNOWN_SPOKE_LABEL } from '../src/lib/dataset.js';

const records = Object.freeze([
  { id: 'a', recorder: 'Most', wheel_type: 'front', environment: 'quiet', spoke_label: 'FL-01' },
  { id: 'b', recorder: 'Sally', wheel_type: 'front', environment: 'quiet', spoke_label: 'FL-01' },
  { id: 'c', recorder: 'Most', wheel_type: 'front', environment: 'noisy', spoke_label: 'FL-01' },
  { id: 'd', recorder: 'Most', wheel_type: 'front', environment: 'quiet', spoke_label: 'FR-01' },
  { id: 'e', recorder: 'Most', wheel_type: 'rear', environment: 'quiet', spoke_label: 'BL-01' },
  { id: 'f', recorder: 'Most', wheel_type: 'front', environment: 'quiet', spoke_label: 'FL-01' },
  { id: 'g', recorder: 'Most', wheel_type: 'front', environment: 'quiet', spoke_label: null },
  { id: 'h', recorder: 'Sally', wheel_type: 'rear', environment: 'quiet' },
  { id: 'i', recorder: 'Most', wheel_type: 'front', environment: 'noisy', spoke_label: '' },
].map(Object.freeze));

test('spoke filters match the exact label and combine with every existing filter', () => {
  assert.deepEqual(filterRecordings(records, { spoke_label: 'FL-01' }).map(({ id }) => id), ['a', 'b', 'c', 'f']);
  const selected = filterRecordings(records, {
    recorder: 'Most', wheel_type: 'front', environment: 'quiet', spoke_label: 'FL-01',
  });
  assert.deepEqual(selected.map(({ id }) => id), ['a', 'f']);
  assert.equal(selected[0], records[0]);
  assert.equal(selected[1], records[5]);
  assert.deepEqual(filterRecordings(records, { wheel_type: 'rear', spoke_label: 'FL-01' }), []);
  assert.deepEqual(filterRecordings(records, { spoke_label: 'FL-0' }), []);
});

test('unknown spokes include legacy null, missing and empty labels and respect other filters', () => {
  assert.deepEqual(filterRecordings(records, { spoke_label: UNKNOWN_SPOKE_LABEL }).map(({ id }) => id), ['g', 'h', 'i']);
  assert.deepEqual(filterRecordings(records, {
    wheel_type: 'front', environment: 'quiet', spoke_label: UNKNOWN_SPOKE_LABEL,
  }).map(({ id }) => id), ['g']);
});

test('clearing or omitting the spoke filter restores every label while retaining other filters', () => {
  for (const filters of [{}, { spoke_label: '' }, { spoke_label: undefined }]) {
    const selected = filterRecordings(records, filters);
    assert.deepEqual(selected, records);
    assert.notEqual(selected, records);
    assert.ok(selected.every((record, index) => record === records[index]));
  }
  assert.deepEqual(
    filterRecordings(records, { wheel_type: 'rear', spoke_label: '' }).map(({ id }) => id),
    ['e', 'h'],
  );
});
