import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { METADATA_FIELDS, exportDataset, metadataRows, serializeMetadata } from '../src/lib/export.js';

function recording(number, overrides = {}) {
  const bytes = Uint8Array.from([0xff, 0xfb, 0xb0, number]);
  return Object.freeze({
    id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    recorded_at: '2026-11-30T03:00:00.000Z',
    recorder: 'Most', wheel_type: 'front',
    spoke_length_mm: 280, spoke_diameter_mm: 1.8, tension_kgf: 100,
    temperature_c: 25, environment: 'quiet', duration_ms: 1200,
    sample_rate_hz: 48000, channels: 1, bitrate_kbps: 192,
    audio_size_bytes: bytes.length,
    blob: new Blob([bytes], { type: 'audio/mpeg' }),
    ...overrides,
  });
}

const labelledQuiet = recording(1, { spoke_label: 'FL01' });
const legacyMissing = recording(2);
const labelledNoisy = recording(3, { spoke_label: 'FL01', environment: 'noisy' });
const legacyNull = recording(4, { spoke_label: null });
const labelledRear = recording(5, { spoke_label: 'BR16', wheel_type: 'rear' });
const mixedRecords = Object.freeze([labelledQuiet, legacyMissing, labelledNoisy, legacyNull, labelledRear]);
const expectedLabels = ['FL01', null, 'FL01', null, 'BR16'];

// Fixture fields contain no quoted commas or line breaks; parse only this simple
// CSV to inspect the public column contract independently of the serializer.
function parseFixtureCsv(csv) {
  const [header, ...lines] = csv.trimEnd().split('\r\n');
  const columns = header.split(',');
  return {
    columns,
    rows: lines.map(line => Object.fromEntries(line.split(',').map((value, index) => [columns[index], value]))),
  };
}

test('JSON exports labelled and legacy clips without inventing spoke labels or changing schema version', () => {
  const rows = JSON.parse(serializeMetadata(mixedRecords, 'json'));
  assert.equal(rows.length, mixedRecords.length);
  assert.deepEqual(rows.map(row => row.spoke_label), expectedLabels);
  assert.deepEqual(rows.map(row => row.id), mixedRecords.map(record => record.id));
  assert.ok(rows.every(row => row.schema_version === 1));
  assert.ok(rows.every(row => Object.hasOwn(row, 'spoke_label')));
  assert.equal(Object.hasOwn(legacyMissing, 'spoke_label'), false, 'export does not assign a label to the source legacy clip');
  assert.equal(legacyNull.spoke_label, null);
});

test('CSV adds one stable spoke_label column and leaves both missing and null legacy labels blank', () => {
  const { columns, rows } = parseFixtureCsv(serializeMetadata(mixedRecords, 'csv'));
  assert.equal(columns.filter(column => column === 'spoke_label').length, 1);
  assert.equal(columns[columns.indexOf('wheel_type') + 1], 'spoke_label');
  assert.deepEqual(columns, METADATA_FIELDS);
  assert.deepEqual(rows.map(row => row.spoke_label), ['FL01', '', 'FL01', '', 'BR16']);
  assert.deepEqual(rows.map(row => row.id), mixedRecords.map(record => record.id));
  assert.ok(rows.every(row => row.schema_version === '1'));
});

for (const format of ['json', 'csv']) {
  test(`mixed legacy and repeated-label ${format.toUpperCase()} ZIP exports preserve every UUID clip and its own audio`, async () => {
    const blob = await exportDataset(mixedRecords, { mode: 'both', format, archive: true });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const metadata = await zip.file(`metadata.${format}`).async('string');
    const rows = format === 'json' ? JSON.parse(metadata) : parseFixtureCsv(metadata).rows;
    assert.deepEqual(rows.map(row => row.spoke_label), format === 'json' ? expectedLabels : ['FL01', '', 'FL01', '', 'BR16']);
    assert.deepEqual(rows.map(row => row.id), mixedRecords.map(record => record.id));
    assert.equal(rows.filter(row => row.spoke_label === 'FL01').length, 2, 'two recordings of the same physical spoke must not be collapsed');

    const audioFiles = Object.values(zip.files).filter(entry => !entry.dir && entry.name.endsWith('.mp3'));
    assert.equal(audioFiles.length, mixedRecords.length, 'labels never replace unique audio filenames');
    assert.deepEqual(audioFiles.map(entry => entry.name).sort(), mixedRecords.map(record => `audio/${record.id}.mp3`).sort());
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const record = mixedRecords[index];
      assert.equal(row.audio_file, `audio/${record.id}.mp3`);
      assert.deepEqual(
        await zip.file(row.audio_file).async('uint8array'),
        new Uint8Array(await record.blob.arrayBuffer()),
        'each metadata row must resolve to its original audio bytes',
      );
    }
    assert.equal(zip.file('audio/FL01.mp3'), null);
    assert.equal(zip.file('audio/BR16.mp3'), null);
  });
}

test('audio paths remain distinct UUID paths when physical spoke labels repeat', () => {
  const rows = metadataRows([labelledQuiet, labelledNoisy]);
  assert.deepEqual(rows.map(row => row.spoke_label), ['FL01', 'FL01']);
  assert.notEqual(rows[0].audio_file, rows[1].audio_file);
  assert.equal(rows[0].audio_file, `audio/${labelledQuiet.id}.mp3`);
  assert.equal(rows[1].audio_file, `audio/${labelledNoisy.id}.mp3`);
});
