import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import { buildApp, serverOptions } from '../src/build-app.js';
import { readRoster } from '../src/roster.js';
import { createTokens, currentQr } from '../src/security.js';

test('QR đổi đúng sau 60 giây, hết hạn đúng lúc và có chữ ký riêng', () => {
  const tokens = createTokens(randomBytes(32));
  const start = 1_800_000_000_123;
  const session = { id: randomUUID(), created_at: new Date(start) };
  const first = currentQr(tokens, session, start);
  assert.equal(first.starts, start);
  assert.equal(first.expires, start + 60_000);
  assert.equal(currentQr(tokens, session, start + 59_999).code, first.code);
  assert.notEqual(currentQr(tokens, session, start + 60_000).code, first.code);
  assert.equal(tokens.read('qr', first.code, start + 59_999).id, session.id);
  assert.equal(tokens.read('qr', first.code, start + 60_000), null);
  assert.equal(tokens.read('pending', first.code, start), null);
  const [value, signature] = first.code.split('.');
  assert.equal(tokens.read('qr', `${value}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`, start), null);
});

test('Danh sách chỉ dùng cột email và chuẩn hóa địa chỉ', () => {
  const roster = '\ufeffID,Email,Status\r\n1, One@SIS.HUST.EDU.VN ,active\r\n2,two@soict.hust.edu.vn,active\r\n';
  assert.deepEqual(readRoster(roster), ['one@sis.hust.edu.vn', 'two@soict.hust.edu.vn']);
  assert.throws(() => readRoster(`${roster}3,one@sis.hust.edu.vn,active\n`), /Email trùng/);
  assert.throws(() => readRoster(`${roster}3,,active\n`), /Email không hợp lệ/);
  assert.throws(() => readRoster(`${roster}3,three2sis.hust.edu.vn,active\n`), /Email không hợp lệ/);
});

test('Sinh viên mở form sau khi quét mà không đăng nhập', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const origin = 'http://127.0.0.1:8080';
  const config = {
    origin, secret: randomBytes(32), secureCookies: false, adminPassword: randomBytes(24).toString('base64url'),
  };
  const id = randomUUID();
  const scope = `/attendance/${id}`;
  const record = { title: 'Buổi thử' };
  let starts = 0;
  const submitted = [];
  const app = await buildApp(Fastify(serverOptions()), config, {
    async formState() { return record; },
    async startAttempt(_id, _browser, expiresAt) {
      starts++;
      record.expires_at = expiresAt;
      return record;
    },
    async submit(_id, _browser, fields) {
      submitted.push(fields);
      return fields.email === 'student1@sis.hust.edu.vn' ? 'saved' : 'not-allowed';
    },
    async sessions() { return []; },
  });
  t.after(() => app.close());
  const token = createTokens(config.secret);
  const exp = now + 10_000;
  const qr = token.seal('qr', { id, exp });
  const scan = await app.inject({ url: `/scan/${qr}` });
  assert.equal(scan.statusCode, 303);
  assert.equal(scan.headers.location, scope);
  const [browserCookie, firstGrant] = scan.headers['set-cookie'].map(value => value.split(';', 1)[0]);
  const sessionCookies = `${browserCookie}; ${firstGrant}`;
  const copied = await app.inject({ url: scope });
  assert.equal(copied.statusCode, 403);
  assert.equal(starts, 0);
  let csrf;
  for (let i = 0; i < 2; i++) {
    const response = await app.inject({ url: scope, headers: { cookie: sessionCookies } });
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /name="email" type="text" inputmode="email"/);
    assert.match(response.body, /data-remaining-ms="10000"/);
    csrf = response.body.match(/name="csrf" value="([A-Za-z0-9_.-]+)"/)[1];
  }
  assert.equal(starts, 1);
  const post = (origin, email, cookie = sessionCookies, formToken = csrf) => app.inject({
    method: 'POST', url: scope, headers: { origin, cookie },
    payload: { csrf: formToken, fullName: 'Sinh viên thử', studentId: '00123', email },
  });
  assert.equal((await post('https://other.example', 'student1@sis.hust.edu.vn')).statusCode, 403);
  assert.equal(submitted.length, 0);
  assert.equal((await post(origin, 'not-in-roster@example.test')).statusCode, 422);
  assert.equal((await post(origin, 'student12example.test')).statusCode, 422);
  assert.equal(submitted.length, 1);
  t.mock.timers.setTime(exp - 1);
  const sameScan = await app.inject({ url: `/scan/${qr}`, headers: { cookie: sessionCookies } });
  assert.equal(sameScan.statusCode, 303);
  assert.equal(sameScan.headers['set-cookie'], undefined);
  const lastMoment = await app.inject({ url: scope, headers: { cookie: sessionCookies } });
  assert.match(lastMoment.body, /data-remaining-ms="1"/);
  for (const email of ['student1@sis.hust.edu.vn', ' Student12sis.hust.edu.vn ', 'STUDENT1@SIS.HUST.EDU.VN']) {
    assert.equal((await post(origin, email)).statusCode, 303);
    assert.deepEqual(submitted.at(-1), { email: 'student1@sis.hust.edu.vn', fullName: 'Sinh viên thử', studentId: '00123' });
  }

  t.mock.timers.setTime(exp);
  assert.equal((await app.inject({ url: `/scan/${qr}` })).statusCode, 410);
  assert.equal((await app.inject({ url: scope, headers: { cookie: sessionCookies } })).statusCode, 410);
  const latePost = await post(origin, 'student1@sis.hust.edu.vn');
  assert.equal(latePost.statusCode, 410);
  assert.match(latePost.body, /quét mã QR hiện tại/);
  assert.equal(submitted.length, 4);

  const nextQr = token.seal('qr', { id, exp: exp + 60_000 });
  const rescan = await app.inject({ url: `/scan/${nextQr}`, headers: { cookie: browserCookie } });
  const nextCookies = `${browserCookie}; ${rescan.headers['set-cookie'].split(';', 1)[0]}`;
  const nextForm = await app.inject({ url: scope, headers: { cookie: nextCookies } });
  assert.equal(nextForm.statusCode, 200);
  assert.match(nextForm.body, /data-remaining-ms="60000"/);
  assert.equal(starts, 2);
  assert.equal((await post(origin, 'student1@sis.hust.edu.vn', nextCookies)).statusCode, 410);
  assert.equal(submitted.length, 4);
  const freshCsrf = nextForm.body.match(/name="csrf" value="([A-Za-z0-9_.-]+)"/)[1];
  assert.equal((await post(origin, 'student1@sis.hust.edu.vn', nextCookies, freshCsrf)).statusCode, 303);
  record.submitted_at = new Date();
  t.mock.timers.setTime(exp + 60_000);
  const confirmed = await app.inject({ url: scope, headers: { cookie: browserCookie } });
  assert.equal(confirmed.statusCode, 200);
  assert.match(confirmed.body, /Đã điểm danh/);

  assert.equal((await app.inject({ url: '/admin', headers: { cookie: sessionCookies } })).statusCode, 401);
  const unauthorized = await app.inject({ method: 'POST', url: '/admin/login', headers: { origin }, payload: { password: 'invalid' } });
  assert.equal(unauthorized.statusCode, 401);
  const login = await app.inject({ method: 'POST', url: '/admin/login', headers: { origin }, payload: { password: config.adminPassword } });
  assert.equal(login.statusCode, 303);
  assert.equal((await app.inject({ url: '/admin', headers: { cookie: login.headers['set-cookie'].split(';')[0] } })).statusCode, 200);
});

test('Buổi Microsoft Forms chỉ chuyển tiếp QR hợp lệ khi buổi còn mở', async t => {
  const origin = 'http://127.0.0.1:8080';
  const microsoftFormUrl = 'https://forms.cloud.microsoft/r/test-form';
  const config = {
    origin, microsoftFormUrl, secret: randomBytes(32), secureCookies: false,
    adminPassword: randomBytes(24).toString('base64url'),
  };
  const id = randomUUID();
  let session;
  let lookups = 0;
  const cycles = new Map();
  const app = await buildApp(Fastify(serverOptions()), config, {
    async sessions() { return session ? [session] : []; },
    async open(title, url) {
      session = { id, title, microsoft_form_url: url, created_at: new Date(), closed_at: null };
      return id;
    },
    async session(requestedId) {
      lookups++;
      return requestedId === id ? session : undefined;
    },
    async microsoftCycle(_id, { starts, expires }) {
      if (!cycles.has(starts)) {
        cycles.set(starts, {
          attendance_code: cycles.size === 0 ? '7PQZFT' : '9PYZFT',
          valid_from: new Date(starts), valid_until: new Date(expires),
        });
      }
      return cycles.get(starts);
    },
    async microsoftCodes() { return [...cycles.values()]; },
    async pauseQr() { session.qr_paused_at = new Date(); },
    async resumeQr() {
      session.qr_resumed_at = new Date(Math.max(Date.now(), session.created_at.getTime() + 1));
      session.qr_paused_at = null;
    },
    async close() { session.closed_at = new Date(); },
  });
  t.after(() => app.close());

  const login = await app.inject({ method: 'POST', url: '/admin/login', headers: { origin }, payload: { password: config.adminPassword } });
  assert.equal(login.statusCode, 303);
  const headers = { origin, cookie: login.headers['set-cookie'].split(';')[0] };
  const dashboard = await app.inject({ url: '/admin', headers });
  assert.match(dashboard.body, /Mở bằng Microsoft Forms/);
  const csrf = dashboard.body.match(/name="csrf" value="([A-Za-z0-9_.-]+)"/)[1];
  const opened = await app.inject({ method: 'POST', url: '/admin/sessions', headers, payload: { csrf, title: 'Buổi Microsoft Forms', destination: 'microsoft' } });
  assert.equal(opened.statusCode, 303);
  assert.equal(session.microsoft_form_url, microsoftFormUrl);

  const sessionPath = opened.headers.location;
  const projector = await app.inject({ url: sessionPath, headers });
  assert.match(projector.body, /Mã điểm danh hiện tại/);
  assert.match(projector.body, /Tải Excel lịch sử mã/);
  assert.equal((await app.inject({ url: `${sessionPath}/excel`, headers })).statusCode, 409);
  const qr = await app.inject({ url: `${sessionPath}/qr`, headers });
  assert.equal(qr.statusCode, 200);
  assert.equal(qr.json().attendanceCode, '7PQZFT');
  const duplicateQr = await app.inject({ url: `${sessionPath}/qr`, headers });
  assert.equal(duplicateQr.json().attendanceCode, '7PQZFT');
  assert.equal(duplicateQr.json().url, qr.json().url);
  const qrPath = new URL(qr.json().url).pathname;
  const scan = await app.inject({ url: qrPath });
  assert.equal(scan.statusCode, 303);
  assert.equal(scan.headers.location, microsoftFormUrl);
  assert.equal(scan.headers['cache-control'], 'no-store');
  assert.equal(scan.headers['set-cookie'], undefined);

  const tokens = createTokens(config.secret);
  const expired = tokens.seal('qr', { id, microsoftForms: true, exp: Date.now() - 1 });
  const beforeExpired = lookups;
  assert.equal((await app.inject({ url: `/scan/${expired}` })).statusCode, 410);
  assert.equal(lookups, beforeExpired);

  assert.equal((await app.inject({ method: 'POST', url: `${sessionPath}/pause`, headers: { ...headers, accept: 'application/json' }, payload: { csrf } })).statusCode, 204);
  assert.deepEqual((await app.inject({ url: `${sessionPath}/qr`, headers })).json(), { paused: true });
  assert.equal((await app.inject({ url: qrPath })).statusCode, 410);

  assert.equal((await app.inject({ method: 'POST', url: `${sessionPath}/resume`, headers, payload: { csrf } })).statusCode, 303);
  const resumed = (await app.inject({ url: `${sessionPath}/qr`, headers })).json();
  assert.equal(resumed.attendanceCode, '9PYZFT');
  const resumedPath = new URL(resumed.url).pathname;
  assert.equal((await app.inject({ url: qrPath })).statusCode, 410);
  assert.equal((await app.inject({ url: resumedPath })).headers.location, microsoftFormUrl);

  const codes = await app.inject({ url: `${sessionPath}/codes`, headers });
  assert.equal(codes.statusCode, 200);
  assert.match(codes.headers['content-disposition'], /lich-su-ma/);
  assert.equal(codes.rawPayload.subarray(0, 2).toString(), 'PK');

  assert.equal((await app.inject({ method: 'POST', url: `${sessionPath}/close`, headers, payload: { csrf } })).statusCode, 303);
  const afterClose = await app.inject({ url: resumedPath });
  assert.equal(afterClose.statusCode, 410);
  assert.equal(afterClose.headers.location, undefined);
});
