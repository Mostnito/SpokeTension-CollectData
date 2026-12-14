import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from './app.js';

async function serve(t, options) {
  const server = createApp(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (path, body) => {
    const response = await fetch(`${base}${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { response, data: await response.json() };
  };
}

function fixture(initial = []) {
  const rows = [...initial];
  let inserts = 0;
  const storage = {
    createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://storage.example/${path}?token=storage-token` }, error: null }),
    info: async () => ({ data: { size: 2048, contentType: 'audio/mpeg' }, error: null }),
    createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: `https://storage.example/${path}?token=download-token`, error: null })), error: null }),
  };
  const client = {
    storage: { from: () => storage, getBucket: async () => ({ data: { id: 'spoke-recordings', public: false }, error: null }) },
    from: () => {
      let selectedId;
      let inserted;
      const query = {
        select: () => query,
        order: () => query,
        limit: async (count) => ({ data: rows.slice(0, count), error: null }),
        eq: (_column, value) => { selectedId = value; return query; },
        maybeSingle: async () => ({ data: rows.find((row) => row.id === selectedId) || null, error: null }),
        range: async (start, end) => ({ data: rows.slice(start, end + 1), error: null }),
        insert: (row) => { inserted = row; return query; },
        single: async () => {
          inserts++;
          const row = { ...inserted, created_at: '2026-11-25T04:00:01.000Z' };
          rows.push(row);
          return { data: row, error: null };
        },
      };
      return query;
    },
  };
  return { rows, storage, client, get inserts() { return inserts; }, options: { env: { SUPABASE_URL: 'https://database.example', SUPABASE_SERVICE_ROLE_KEY: 'server-secret' }, clientFactory: () => client, now: () => 1000 } };
}

const metadata = {
  recorded_at: '2026-11-25T04:00:00.000Z', recorder: 'Most', wheel_type: 'front',
  spoke_length_mm: 290, spoke_diameter_mm: 2, tension_kgf: 100, temperature_c: 24,
  environment: 'quiet', duration_ms: 3000, sample_rate_hz: 48000, channels: 1, bitrate_kbps: 192,
};

test('unconfigured API reports setup state without pretending to save', async (t) => {
  const request = await serve(t, { env: {} });
  const status = await request('/api/status');
  assert.equal(status.response.status, 200);
  assert.equal(status.data.configured, false);
  assert.equal(status.data.connected, false);
  assert.equal(status.response.headers.get('cache-control'), 'no-store');
  for (const [path, body] of [['/api/records', undefined], ['/api/uploads', { audio_size_bytes: 2048 }]]) {
    const result = await request(path, body);
    assert.equal(result.response.status, 503);
    assert.equal(result.data.error.code, 'NOT_CONFIGURED');
  }
});

test('status verifies both database access and private storage before reporting connected', async (t) => {
  const mock = fixture();
  const request = await serve(t, mock.options);
  const healthy = await request('/api/status');
  assert.equal(healthy.data.configured, true);
  assert.equal(healthy.data.connected, true);
  assert.equal(healthy.data.spoke_labels_ready, true);
  mock.client.storage.getBucket = async () => ({ data: null, error: { message: 'Provider response contains server-secret' } });
  const missingBucket = await request('/api/status');
  assert.equal(missingBucket.data.configured, true);
  assert.equal(missingBucket.data.connected, false);
  assert.equal(missingBucket.data.error.code, 'CONNECTION_FAILED');
  assert.equal(JSON.stringify(missingBucket.data).includes('server-secret'), false);
  mock.client.storage.getBucket = async () => ({ data: { public: true }, error: null });
  const publicBucket = await request('/api/status');
  assert.equal(publicBucket.data.connected, false);
  assert.equal(publicBucket.data.error.code, 'BUCKET_NOT_PRIVATE');
});

test('a pending spoke-label migration does not mark a working database disconnected', async (t) => {
  const mock = fixture();
  const from = mock.client.from;
  let labelProbeCount = 0;
  mock.client.from = (...args) => {
    const query = from(...args);
    let selected;
    const limit = query.limit;
    query.select = (columns) => { selected = columns; return query; };
    query.limit = async (count) => {
      if (selected === 'spoke_label') {
        labelProbeCount++;
        return { data: null, error: { message: 'Column missing; provider detail server-secret' } };
      }
      return limit(count);
    };
    return query;
  };
  const request = await serve(t, mock.options);
  const status = await request('/api/status');
  assert.equal(status.response.status, 200);
  assert.equal(status.data.connected, true);
  assert.equal(status.data.spoke_labels_ready, false);
  assert.equal(labelProbeCount, 1);
  assert.equal(JSON.stringify(status.data).includes('server-secret'), false);
  mock.client.storage.getBucket = async () => ({ data: { public: true }, error: null });
  const unavailable = await request('/api/status');
  assert.equal(unavailable.data.connected, false);
  assert.equal(unavailable.data.spoke_labels_ready, false);
  assert.equal(labelProbeCount, 1, 'do not probe the new column until ordinary database and bucket checks pass');
});

test('status reports configured but disconnected when database access fails', async (t) => {
  const mock = fixture();
  const from = mock.client.from;
  mock.client.from = (...args) => {
    const query = from(...args);
    query.limit = async () => ({ data: null, error: { message: 'bad credentials server-secret' } });
    return query;
  };
  const request = await serve(t, mock.options);
  const result = await request('/api/status');
  assert.equal(result.response.status, 200);
  assert.equal(result.data.configured, true);
  assert.equal(result.data.connected, false);
  assert.equal(JSON.stringify(result.data).includes('server-secret'), false);
});

test('signed upload and finalization save validated metadata and retry idempotently', async (t) => {
  const mock = fixture();
  const request = await serve(t, mock.options);
  const { data: upload, response } = await request('/api/uploads', { audio_size_bytes: 2048 });
  assert.equal(response.status, 201);
  assert.equal(upload.audio_path, `${upload.id}.mp3`);
  assert.equal(upload.upload_url.includes('storage-token'), true);
  assert.equal(JSON.stringify(upload).includes('server-secret'), false);
  const body = { ...metadata, id: upload.id, upload_token: upload.upload_token, audio_path: 'injected.mp3', audio_size_bytes: 500 };
  const saved = await request('/api/records', body);
  assert.equal(saved.response.status, 201);
  assert.equal(saved.data.record.audio_size_bytes, 2048);
  assert.equal(saved.data.record.audio_path, upload.audio_path);
  assert.equal(saved.data.record.audio_url.includes('download-token'), true);
  assert.equal(saved.data.record.spoke_label, null);
  const retry = await request('/api/records', body);
  assert.equal(retry.response.status, 200);
  assert.equal(mock.inserts, 1);
});

test('repeated spoke labels persist on separate clips while idempotent retries keep the original label', async (t) => {
  const mock = fixture();
  const request = await serve(t, mock.options);
  const { data: firstUpload } = await request('/api/uploads', { audio_size_bytes: 2048 });
  const firstBody = { ...metadata, spoke_label: 'FL-04', id: firstUpload.id, upload_token: firstUpload.upload_token };
  const first = await request('/api/records', firstBody);
  assert.equal(first.response.status, 201);
  assert.equal(first.data.record.spoke_label, 'FL-04');
  const changedRetry = await request('/api/records', { ...firstBody, spoke_label: 'FR-10' });
  assert.equal(changedRetry.response.status, 200);
  assert.equal(changedRetry.data.record.spoke_label, 'FL-04');
  const legacyRetry = await request('/api/records', { ...firstBody, spoke_label: undefined });
  assert.equal(legacyRetry.response.status, 200);
  assert.equal(legacyRetry.data.record.spoke_label, 'FL-04');
  const { data: secondUpload } = await request('/api/uploads', { audio_size_bytes: 2048 });
  const second = await request('/api/records', { ...firstBody, id: secondUpload.id, upload_token: secondUpload.upload_token });
  assert.equal(second.response.status, 201);
  assert.equal(second.data.record.spoke_label, 'FL-04');
  assert.notEqual(second.data.record.id, first.data.record.id);
  assert.equal(mock.inserts, 2);
  const listing = await request('/api/records');
  assert.deepEqual(listing.data.records.map((row) => row.spoke_label), ['FL-04', 'FL-04']);
});

test('an invalid label cannot commit metadata and can be corrected using the same uploaded receipt', async (t) => {
  const mock = fixture();
  const request = await serve(t, mock.options);
  const { data: upload } = await request('/api/uploads', { audio_size_bytes: 2048 });
  const body = { ...metadata, id: upload.id, upload_token: upload.upload_token };
  const invalid = await request('/api/records', { ...body, spoke_label: 'BL-16' });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.data.error.code, 'INVALID_SPOKE_LABEL');
  assert.equal(mock.inserts, 0);
  const corrected = await request('/api/records', { ...body, spoke_label: 'FL-10' });
  assert.equal(corrected.response.status, 201);
  assert.equal(corrected.data.record.spoke_label, 'FL-10');
  assert.equal(corrected.data.record.id, upload.id);
  assert.equal(mock.inserts, 1);
});

test('an expired receipt can recover a completed save but cannot insert a new recording', async (t) => {
  const mock = fixture();
  let clock = 1000;
  mock.options.now = () => clock;
  const request = await serve(t, mock.options);
  const { data: upload } = await request('/api/uploads', { audio_size_bytes: 2048 });
  const body = { ...metadata, id: upload.id, upload_token: upload.upload_token };
  const saved = await request('/api/records', body);
  assert.equal(saved.response.status, 201);
  clock += 2 * 60 * 60 * 1000;
  const retry = await request('/api/records', body);
  assert.equal(retry.response.status, 200);
  assert.equal(retry.data.record.id, upload.id);
  assert.equal(mock.inserts, 1);
  const { data: unfinished } = await request('/api/uploads', { audio_size_bytes: 2048 });
  clock += 2 * 60 * 60 * 1000;
  const expired = await request('/api/records', { ...metadata, id: unfinished.id, upload_token: unfinished.upload_token });
  assert.equal(expired.response.status, 400);
  assert.equal(expired.data.error.code, 'INVALID_UPLOAD');
  assert.equal(mock.inserts, 1);
});

test('finalization rejects failed or mismatched storage uploads before any insert', async (t) => {
  const mock = fixture();
  const request = await serve(t, mock.options);
  const { data: upload } = await request('/api/uploads', { audio_size_bytes: 2048 });
  const body = { ...metadata, id: upload.id, upload_token: upload.upload_token };
  for (const object of [{ size: 2047, contentType: 'audio/mpeg' }, { size: 2048, contentType: 'text/plain' }]) {
    mock.storage.info = async () => ({ data: object, error: null });
    const result = await request('/api/records', body);
    assert.equal(result.response.status, 400);
    assert.equal(result.data.error.code, 'INVALID_AUDIO');
  }
  mock.storage.info = async () => ({ data: null, error: { message: 'missing' } });
  const missing = await request('/api/records', body);
  assert.equal(missing.response.status, 409);
  assert.equal(mock.inserts, 0);
});

test('record listing includes every database page and matching signed audio URL', async (t) => {
  const mock = fixture(Array.from({ length: 1003 }, (_, i) => ({ id: String(i), audio_path: `${i}.mp3` })));
  const request = await serve(t, mock.options);
  const result = await request('/api/records');
  assert.equal(result.response.status, 200);
  assert.equal(result.data.records.length, 1003);
  assert.equal(result.data.records[1002].audio_url, 'https://storage.example/1002.mp3?token=download-token');
});
