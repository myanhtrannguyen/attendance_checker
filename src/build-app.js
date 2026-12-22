import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LogController } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import QRCode from 'qrcode';
import { attendanceWorkbook, microsoftCodesWorkbook } from './excel.js';
import { normalizeAttendanceEmail } from './roster.js';
import { AUTH_MS, BROWSER_MS, cookieNames, createTokens, currentQr, isUuid, qrEpoch } from './security.js';
import * as views from './views.js';

const SESSION_PATH = '/attendance/';
const css = await readFile(new URL('../public/site.css', import.meta.url));
const projectorJs = await readFile(new URL('../public/projector.js', import.meta.url));
const studentFormJs = await readFile(new URL('../public/student-form.js', import.meta.url));

function textField(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function serverOptions() {
  return {
    bodyLimit: 8192, requestTimeout: 15_000, keepAliveTimeout: 65_000,
    routerOptions: { maxParamLength: 256 },
    logger: true, logController: new LogController({ disableRequestLogging: true }),
  };
}

export async function buildApp(app, config, store, { ready = async () => {} } = {}) {
  await app.register(cookie);
  await app.register(formbody);
  const tokens = createTokens(config.secret);
  const adminPasswordHash = createHash('sha256').update(config.adminPassword).digest();
  const adminSecret = createHmac('sha256', config.secret).update('admin-session').update(adminPasswordHash).digest();
  const adminTokens = createTokens(adminSecret);
  const names = cookieNames(config.secureCookies);
  const cookieOptions = { httpOnly: true, secure: config.secureCookies, sameSite: 'lax', path: '/' };
  const qrImages = new Map();

  function setCookie(reply, name, purpose, payload) {
    const maxAge = Math.max(0, Math.ceil((payload.exp - Date.now()) / 1000));
    reply.setCookie(name, tokens.seal(purpose, payload), { ...cookieOptions, maxAge });
  }

  function browser(request) {
    return tokens.read('browser', request.cookies[names.browser]);
  }

  function adminSession(request) {
    return adminTokens.read('admin', request.cookies[names.admin]);
  }

  function pending(request, id, browserId) {
    const grant = tokens.read('pending-qr', request.cookies[names.pending(id)]);
    return grant?.id === id && grant.browser === browserId ? grant : null;
  }

  function html(reply, content, status = 200) {
    return reply.code(status).type('text/html; charset=utf-8').send(content);
  }

  function message(reply, title, detail, status) {
    return html(reply, views.message(title, detail), status);
  }

  function postAllowed(request, identity) {
    return request.headers.origin === config.origin && request.body?.csrf === identity.csrf;
  }

  function admin(request, reply, { api = false } = {}) {
    const identity = adminSession(request);
    if (identity) return identity;
    if (api) reply.code(401).send({ error: 'Chưa xác thực giảng viên' });
    else html(reply, views.adminLogin(), 401);
    return null;
  }

  function cannotAccess(reply) {
    return message(reply, 'Chưa mở được form', 'Hãy quét mã QR hiện tại trên màn hình giảng viên.', 403);
  }

  function expiredQr(reply) {
    return message(reply, 'Mã QR đã hết hạn hoặc không hợp lệ', 'Hãy quét mã mới trên màn hình giảng viên.', 410);
  }

  function expiredForm(reply) {
    return message(reply, 'Lượt điền đã hết hạn', 'Hãy quét mã QR hiện tại trên màn hình giảng viên để điền lại.', 410);
  }

  function pausedQr(reply) {
    return message(reply, 'QR đang tạm dừng', 'Hãy chờ giảng viên mở lại rồi quét mã mới.', 410);
  }

  async function form(request, reply, fields, error) {
    const { id } = request.params;
    if (!isUuid(id)) return cannotAccess(reply);
    const device = browser(request);
    if (!device) return cannotAccess(reply);
    const grant = pending(request, id, device.id);

    const state = await store.formState(id, device.id);
    if (!state) return message(reply, 'Không tìm thấy buổi học', 'Hãy kiểm tra mã QR đang được chiếu.', 404);
    if (state.submitted_at) return html(reply, views.confirmed(state));
    if (state.closed_at) return message(reply, 'Buổi điểm danh đã đóng', 'Liên hệ giảng viên phụ trách nếu cần hỗ trợ.', 410);
    if (state.qr_paused_at) return pausedQr(reply);

    if (!grant || grant.epoch !== state.qr_resumed_at?.getTime()) return expiredForm(reply);
    if (state.expires_at?.getTime() !== grant.exp) {
      if (error) return expiredForm(reply);
      const attempt = await store.startAttempt(id, device.id, new Date(grant.exp), grant.epoch);
      if (!attempt) return expiredForm(reply);
    }
    const remainingMs = grant.exp - Date.now();
    if (remainingMs <= 0) return expiredForm(reply);
    const csrf = tokens.seal('student-form-qr', { id, browser: device.id, exp: grant.exp, epoch: grant.epoch });
    return html(reply, views.studentForm(id, state, csrf, remainingMs, fields, error), error ? 422 : 200);
  }

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'",
    });
    if (config.secureCookies) reply.header('Strict-Transport-Security', 'max-age=31536000');
  });

  app.setErrorHandler((error, request, reply) => {
    const clientError = error.statusCode >= 400 && error.statusCode < 500;
    if (!clientError) request.log.error({ code: error.code, name: error.name, route: request.routeOptions.url }, 'Request failed');
    if (clientError) return message(reply, 'Yêu cầu không hợp lệ', 'Hãy kiểm tra dữ liệu và thử lại.', error.statusCode);
    reply.header('Retry-After', '2');
    return message(reply, 'Hệ thống đang bận', 'Vui lòng thử lại sau ít giây.', 503);
  });

  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async () => { await ready(); return { status: 'ok' }; });
  app.get('/assets/site.css', async (_request, reply) => reply.header('Cache-Control', 'public, max-age=3600').type('text/css; charset=utf-8').send(css));
  app.get('/assets/projector.js', async (_request, reply) => reply.header('Cache-Control', 'public, max-age=3600').type('text/javascript; charset=utf-8').send(projectorJs));
  app.get('/assets/student-form.js', async (_request, reply) => reply.header('Cache-Control', 'public, max-age=3600').type('text/javascript; charset=utf-8').send(studentFormJs));
  app.get('/', async (_request, reply) => html(reply, views.home()));

  app.get('/scan/:code', async (request, reply) => {
    reply.header('Referrer-Policy', 'no-referrer');
    const now = Date.now();
    const qr = tokens.read('qr', request.params.code, now);
    if (!qr || !isUuid(qr.id)) return expiredQr(reply);

    if (qr.microsoftForms === true) {
      const session = await store.session(qr.id);
      if (!session?.microsoft_form_url || Date.now() >= qr.exp) return expiredQr(reply);
      if (session.closed_at) return message(reply, 'Buổi điểm danh đã đóng', 'Liên hệ giảng viên phụ trách nếu cần hỗ trợ.', 410);
      if (session.qr_paused_at) return pausedQr(reply);
      if ((qr.epoch ?? session.created_at.getTime()) !== qrEpoch(session)) return expiredQr(reply);
      return reply.redirect(session.microsoft_form_url, 303);
    }

    let id = browser(request)?.id;
    if (!id) {
      id = randomUUID();
      setCookie(reply, names.browser, 'browser', { id, exp: now + BROWSER_MS });
    }
    const grant = pending(request, qr.id, id);
    if ((grant?.epoch ?? 0) > (qr.epoch ?? 0)) return expiredQr(reply);
    if (grant?.exp !== qr.exp || grant?.epoch !== qr.epoch) {
      setCookie(reply, names.pending(qr.id), 'pending-qr', { id: qr.id, browser: id, exp: qr.exp, epoch: qr.epoch });
    }
    return reply.redirect(`${SESSION_PATH}${qr.id}`, 303);
  });

  app.post('/admin/login', async (request, reply) => {
    if (request.headers.origin !== config.origin) return reply.code(403).send();
    const password = typeof request.body?.password === 'string' ? request.body.password : '';
    const provided = createHash('sha256').update(password).digest();
    if (!timingSafeEqual(adminPasswordHash, provided)) {
      request.log.warn('Invalid administrator password');
      return html(reply, views.adminLogin('Mật khẩu không đúng.'), 401);
    }
    const session = adminTokens.seal('admin', { csrf: randomUUID(), exp: Date.now() + AUTH_MS });
    reply.setCookie(names.admin, session, { ...cookieOptions, maxAge: AUTH_MS / 1000 });
    return reply.redirect('/admin', 303);
  });

  app.post('/auth/logout', async (request, reply) => {
    const identity = adminSession(request);
    if (!identity || !postAllowed(request, identity)) return reply.code(403).send();
    reply.clearCookie(names.admin, cookieOptions);
    return reply.redirect('/admin', 303);
  });

  app.get('/attendance/:id', async (request, reply) => form(request, reply));
  app.post('/attendance/:id', async (request, reply) => {
    const receivedAt = Date.now();
    const { id } = request.params;
    const device = browser(request);
    if (!isUuid(id) || !device || request.headers.origin !== config.origin) return cannotAccess(reply);
    const csrf = tokens.read('student-form-qr', request.body?.csrf, receivedAt);
    if (!csrf) return expiredForm(reply);
    if (csrf.id !== id || csrf.browser !== device.id) return cannotAccess(reply);
    const fullName = textField(request.body?.fullName);
    const studentId = textField(request.body?.studentId).toUpperCase();
    const enteredEmail = textField(request.body?.email);
    const email = normalizeAttendanceEmail(enteredEmail);
    const fields = { fullName, studentId, email: email ?? enteredEmail };
    if (fullName.length < 2 || fullName.length > 120 || !/\p{L}/u.test(fullName) || /[\p{Cc}\p{Cf}]/u.test(fullName) || !/^[0-9A-Z-]{3,24}$/.test(studentId)) {
      return form(request, reply, fields, 'Hãy nhập họ và tên, cùng MSSV gồm 3–24 chữ cái, chữ số hoặc dấu gạch ngang.');
    }
    if (!email) return form(request, reply, fields, 'Hãy nhập địa chỉ email HUST hợp lệ.');
    const result = await store.submit(id, device.id, { email, fullName, studentId }, new Date(receivedAt), csrf.epoch);
    if (result === 'saved') return reply.redirect(`${SESSION_PATH}${id}`, 303);
    if (result === 'paused') return pausedQr(reply);
    if (result === 'expired') return expiredForm(reply);
    if (result === 'duplicate' || result === 'not-allowed') {
      return form(request, reply, fields, 'Email này không có trong danh sách hoặc đã được dùng để điểm danh buổi này.');
    }
    return message(reply, 'Chưa thể ghi nhận điểm danh', 'Lượt điền có thể đã hết hạn hoặc buổi điểm danh đã đóng.', 409);
  });

  app.get('/admin', async (request, reply) => {
    const identity = admin(request, reply);
    if (identity) return html(reply, views.dashboard(await store.sessions(), identity.csrf, Boolean(config.microsoftFormUrl)));
    return reply;
  });

  app.post('/admin/sessions', async (request, reply) => {
    const identity = admin(request, reply);
    if (!identity) return reply;
    if (!postAllowed(request, identity)) return reply.code(403).send();
    const title = textField(request.body?.title);
    if (!title || title.length > 120) return message(reply, 'Tên buổi học không hợp lệ', 'Nhập tên từ 1 đến 120 ký tự.', 422);
    const usesMicrosoftForms = request.body?.destination === 'microsoft';
    if (usesMicrosoftForms && !config.microsoftFormUrl) {
      return message(reply, 'Chưa có link Microsoft Forms', 'Hãy cấu hình link nhận phản hồi trước khi mở buổi.', 409);
    }
    const id = await store.open(title, usesMicrosoftForms ? config.microsoftFormUrl : null);
    return reply.redirect(`/admin/sessions/${id}`, 303);
  });

  for (const action of ['page', 'qr', 'excel', 'codes', 'close', 'pause', 'resume']) {
    const suffix = action === 'page' ? '' : `/${action}`;
    const changesSession = ['close', 'pause', 'resume'].includes(action);
    app.route({ method: changesSession ? 'POST' : 'GET', url: `/admin/sessions/:id${suffix}`, async handler(request, reply) {
      const identity = admin(request, reply, { api: action === 'qr' });
      if (!identity) return reply;
      const { id } = request.params;
      const session = isUuid(id) && await store.session(id);
      if (!session) return message(reply, 'Không tìm thấy buổi học', 'Hãy chọn lại buổi điểm danh.', 404);
      if (action === 'page') return html(reply, views.project(session, identity.csrf));
      if (changesSession) {
        if (!postAllowed(request, identity)) return reply.code(403).send();
        if (action === 'close') await store.close(id);
        else {
          if (session.closed_at) return reply.code(409).send();
          if (action === 'pause') await store.pauseQr(id);
          else await store.resumeQr(id);
          if (request.headers.accept === 'application/json') return reply.code(204).send();
        }
        return reply.redirect(`/admin/sessions/${id}`, 303);
      }
      if (action === 'codes') {
        if (!session.microsoft_form_url) return reply.code(404).send();
        const workbook = await microsoftCodesWorkbook(await store.microsoftCodes(id));
        return reply.header('Content-Disposition', `attachment; filename="lich-su-ma-${id}.xlsx"`)
          .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(workbook);
      }
      if (action === 'excel') {
        if (session.microsoft_form_url) {
          return message(reply, 'Kết quả Microsoft Forms', 'Mở biểu mẫu gốc và chọn Open in Excel trong mục Responses.', 409);
        }
        const workbook = await attendanceWorkbook(await store.results(id));
        return reply.header('Content-Disposition', `attachment; filename="diem-danh-${id}.xlsx"`)
          .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(workbook);
      }
      if (session.closed_at) return reply.code(410).send({ closed: true });
      if (session.qr_paused_at) return { paused: true };
      const cycle = currentQr(tokens, session);
      const { code, expires } = cycle;
      let attendanceCode;
      if (session.microsoft_form_url) {
        const issued = await store.microsoftCycle(id, cycle);
        if (!issued) return reply.code(409).send();
        attendanceCode = issued.attendance_code;
      }
      const url = `${config.origin}/scan/${code}`;
      let image = qrImages.get(code);
      if (!image) {
        image = QRCode.toDataURL(url, { width: 640, margin: 4, errorCorrectionLevel: 'M' });
        qrImages.set(code, image);
        image.catch(() => qrImages.delete(code));
        if (qrImages.size > 32) qrImages.delete(qrImages.keys().next().value);
      }
      return { image: await image, url, attendanceCode, remainingMs: Math.max(0, expires - Date.now()) };
    } });
  }

  return app;
}
