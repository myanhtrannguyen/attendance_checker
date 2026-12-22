import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import { performance } from 'node:perf_hooks';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:8080');
const count = Number(process.argv[3] || 2000);
const port = Number(process.env.LOAD_CONNECT_PORT || origin.port || 80);
const password = process.env.ADMIN_PASSWORD;
if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
  throw new Error('Bài thử tải chỉ chạy trên bản demo HTTP cục bộ');
}
if (!Number.isInteger(count) || count < 1 || count > 10_000) throw new Error('Số người thử phải từ 1 đến 10000');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Cổng kết nối không hợp lệ');
if (!password) throw new Error('Cần truyền ADMIN_PASSWORD của bản thử cục bộ');
const agent = new Agent({ keepAlive: true, maxSockets: count, maxFreeSockets: count });

function client() {
  const cookies = new Map();
  return (method, path, fields) => new Promise((resolve, reject) => {
    const started = performance.now();
    const body = fields && new URLSearchParams(fields).toString();
    const target = new URL(path, origin);
    assert.equal(target.origin, origin.origin);
    const headers = { Host: origin.host, Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') };
    if (body !== undefined) {
      headers.Origin = origin.origin;
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const outgoing = request(target, { method, port, agent, headers, signal: AbortSignal.timeout(25_000) }, response => {
      for (const cookie of response.headers['set-cookie'] || []) {
        const pair = cookie.split(';', 1)[0];
        const split = pair.indexOf('=');
        cookies.set(pair.slice(0, split), pair.slice(split + 1));
      }
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks), ms: performance.now() - started,
      }));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function csrf(response) {
  const value = response.body.toString().match(/name="csrf" value="([A-Za-z0-9_.-]+)"/)?.[1];
  assert.ok(value, `Thiếu CSRF trong HTTP ${response.status}`);
  return value;
}

async function burst(label, people, operation, expected) {
  const responses = await Promise.allSettled(people.map(operation));
  const errors = new Map();
  const timings = [];
  for (const response of responses) {
    if (response.status === 'fulfilled' && response.value.status === expected) {
      timings.push(response.value.ms);
    } else {
      const reason = response.status === 'fulfilled' ? `HTTP ${response.value.status}` : `${response.reason.code || response.reason.message}`;
      errors.set(reason, (errors.get(reason) || 0) + 1);
    }
  }
  timings.sort((a, b) => a - b);
  const percentile = p => `${Math.round(timings[Math.ceil(timings.length * p) - 1] || 0)} ms`;
  console.log(`${label} | ${timings.length}/${people.length} thành công | p50 ${percentile(.5)} | p95 ${percentile(.95)} | p99 ${percentile(.99)}`);
  assert.equal(errors.size, 0, JSON.stringify(Object.fromEntries(errors)));
  return responses.map(result => result.value);
}

const admin = client();
let adminToken;
let adminPath;
try {
  assert.equal((await admin('POST', '/admin/login', { password })).status, 303, 'Không đăng nhập được trang quản trị cục bộ');
  adminToken = csrf(await admin('GET', '/admin'));
  const opened = await admin('POST', '/admin/sessions', { csrf: adminToken, title: `Load test ${new Date().toISOString()}` });
  assert.equal(opened.status, 303);
  adminPath = opened.headers.location;
  const qr = await admin('GET', `${adminPath}/qr`);
  assert.equal(qr.status, 200);
  const scan = new URL(JSON.parse(qr.body).url).pathname;
  const id = adminPath.split('/').at(-1);
  const form = `/attendance/${id}`;
  assert.equal((await client()('GET', form)).status, 403, 'URL form sao chép phải bị từ chối');

  const people = Array.from({ length: count }, () => client());
  await burst('Quét cùng mã QR', people, person => person('GET', scan), 303);
  const forms = await burst('Mở form', people, person => person('GET', form), 200);
  const payloads = forms.map((response, index) => ({
    csrf: csrf(response), fullName: `Sinh viên mô phỏng ${index + 1}`, studentId: `TEST-${index + 1}`,
    email: `student${index + 1}@example.test`,
  }));
  await burst('Gửi điểm danh', people, (person, index) => person('POST', form, payloads[index]), 303);
  const confirmations = await burst('Xem xác nhận', people, person => person('GET', form), 200);
  assert.ok(confirmations.every(response => response.body.includes('Đã điểm danh')));

  const differentBrowser = client();
  const latestQr = JSON.parse((await admin('GET', `${adminPath}/qr`)).body);
  assert.equal((await differentBrowser('GET', new URL(latestQr.url).pathname)).status, 303);
  const openedAgain = await differentBrowser('GET', form);
  assert.equal(openedAgain.status, 200);
  const duplicate = await differentBrowser('POST', form, { ...payloads[0], csrf: csrf(openedAgain) });
  assert.equal(duplicate.status, 422);
  const outsider = await differentBrowser('POST', form, {
    ...payloads[0], csrf: csrf(openedAgain), email: 'not-in-roster@example.test',
  });
  assert.equal(outsider.status, 422);
  const repeated = await Promise.all(Array.from({ length: 4 }, () => people[0]('POST', form, payloads[0])));
  assert.ok(repeated.every(response => response.status === 303));

  const xlsx = await admin('GET', `${adminPath}/excel`);
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.body.subarray(0, 2).toString(), 'PK');
  console.log(`Excel ${xlsx.body.length} byte | Buổi ${id}`);
} finally {
  try {
    if (adminPath) {
      const closed = await admin('POST', `${adminPath}/close`, { csrf: adminToken });
      assert.equal(closed.status, 303);
      assert.equal((await admin('GET', `${adminPath}/qr`)).status, 410);
    }
  } finally {
    agent.destroy();
  }
}
