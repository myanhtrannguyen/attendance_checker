const timeFormat = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh',
});

function h(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function page(title, body, { admin = false, projector = false, presentation = false, student = false } = {}) {
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#f2f5f9">
  <title>${h(title)} · Điểm danh</title>
  <link rel="stylesheet" href="/assets/site.css?v=4">
  ${projector ? '<script src="/assets/projector.js?v=4" defer></script>' : ''}
  ${student ? '<script src="/assets/student-form.js" defer></script>' : ''}
</head>
<body>
  <header class="site-header"><a href="${admin ? '/admin' : '/'}" class="brand"><span class="brand-mark" aria-hidden="true"></span>Điểm danh</a></header>
  <main class="${presentation ? 'presentation-main' : admin ? 'wide' : 'narrow'}">${body}</main>
</body>
</html>`;
}

export function message(title, detail) {
  return page(title, `<section class="card"><h1>${h(title)}</h1><p>${h(detail)}</p></section>`);
}

export function home() {
  return page('Điểm danh', '<section class="card"><h1>Điểm danh</h1><p>Dùng camera điện thoại quét mã QR đang chiếu trong lớp.</p><a class="text-link" href="/admin">Trang giảng viên</a></section>');
}

export function adminLogin(error = '') {
  const title = 'Đăng nhập dành cho giảng viên';
  return page(title, `<section class="card"><h1>${title}</h1>
    ${error ? `<p class="error" role="alert">${h(error)}</p>` : ''}
    <form method="post" action="/admin/login" class="stack">
      <label>Mật khẩu giảng viên<input name="password" type="password" autocomplete="current-password" maxlength="86" required></label>
      <button type="submit">Đăng nhập</button>
    </form></section>`);
}

export function studentForm(id, state, csrf, remainingMs, fields = {}, error = '') {
  return page('Xác nhận điểm danh', `<section class="card">
    <p class="eyebrow">${h(state.title)}</p><h1>Xác nhận điểm danh</h1>
    ${error ? `<p class="error" role="alert">${h(error)}</p>` : ''}
    <p id="form-countdown">Còn ${Math.ceil(remainingMs / 1000)} giây để gửi điểm danh.</p>
    <p id="form-expired" class="error" role="status" hidden>Mã QR đã đổi. Hãy quét mã hiện tại trên màn hình để điền lại.</p>
    <form method="post" action="/attendance/${h(id)}" class="stack" data-remaining-ms="${remainingMs}">
      <input type="hidden" name="csrf" value="${h(csrf)}">
      <label>Họ và tên<input name="fullName" autocomplete="name" maxlength="120" required value="${h(fields.fullName)}"></label>
      <label>MSSV<input name="studentId" autocapitalize="characters" spellcheck="false" maxlength="24" required value="${h(fields.studentId)}"></label>
      <label>Email HUST<input name="email" type="text" inputmode="email" autocomplete="email" maxlength="254" autocapitalize="none" spellcheck="false" required value="${h(fields.email)}"></label>
      <button type="submit">Gửi điểm danh</button>
    </form>
  </section>`, { student: true });
}

export function confirmed(state) {
  return page('Đã điểm danh', `<section class="card"><p class="eyebrow">${h(state.title)}</p>
    <h1>Đã điểm danh</h1><p>Đã ghi nhận lúc ${h(timeFormat.format(state.submitted_at))}.</p></section>`);
}

function logout(csrf) {
  return `<form method="post" action="/auth/logout" class="inline-form">
    <input type="hidden" name="csrf" value="${h(csrf)}">
    <button type="submit" class="text-link">Đăng xuất</button></form>`;
}

export function dashboard(sessions, csrf, microsoftFormsEnabled) {
  const list = sessions.map(session => `<li class="session-row">
    <div><a href="/admin/sessions/${h(session.id)}"><strong>${h(session.title)}</strong></a>
    <div class="muted">${h(timeFormat.format(session.created_at))} · ${session.closed_at ? 'Đã đóng' : session.qr_paused_at ? 'Tạm dừng' : 'Đang mở'}${session.microsoft_form_url ? ' · Microsoft Forms' : ''}</div></div>
    ${session.microsoft_form_url ? '' : `<a class="button secondary" href="/admin/sessions/${h(session.id)}/excel">Tải Excel</a>`}
  </li>`).join('');
  return page('Quản lý điểm danh', `<div class="page-heading"><h1>Quản lý điểm danh</h1>${logout(csrf)}</div>
    <section class="card"><h2>Mở buổi điểm danh</h2>
      <form class="new-session" method="post" action="/admin/sessions">
        <input type="hidden" name="csrf" value="${h(csrf)}">
        <label>Tên buổi học<input name="title" maxlength="120" required placeholder="Ví dụ: Buổi 1 · Lớp AI"></label>
        <div class="actions"><button type="submit">Mở điểm danh</button>
        ${microsoftFormsEnabled ? '<button type="submit" name="destination" value="microsoft" class="secondary">Mở bằng Microsoft Forms</button>' : ''}</div>
      </form>
    </section>
    <section class="card"><h2>Các buổi gần đây</h2>${list ? `<ul class="session-list">${list}</ul>` : '<p>Chưa có buổi điểm danh.</p>'}</section>`, { admin: true });
}

export function project(session, csrf) {
  const id = h(session.id);
  const path = `/admin/sessions/${id}`;
  const paused = Boolean(session.qr_paused_at);
  const microsoft = Boolean(session.microsoft_form_url);
  const closedText = microsoft ? 'QR của buổi đã tắt.' : 'Buổi điểm danh đã đóng.';
  const live = session.closed_at ? `<p class="presentation-closed">${closedText}</p>` : `
    <div class="presentation-content">
      <div class="qr-frame presentation-qr"><img id="qr-image" alt="Mã QR điểm danh" hidden></div>
      <div class="presentation-details">
        ${microsoft ? `<p class="presentation-label">Mã điểm danh hiện tại</p>
        <p id="attendance-code" class="attendance-code">······</p>` : `<p class="presentation-label">Thời gian còn lại</p>
        <p class="attendance-code"><span id="qr-seconds">–</span> <small>giây</small></p>`}
        <progress id="qr-progress" class="qr-progress" max="60" value="0" aria-label="Thời gian còn lại của mã QR"></progress>
        <p id="qr-status" class="presentation-countdown">${paused ? 'QR đang tạm dừng.' : 'Đang tải mã QR…'}</p>
        <div class="presentation-actions">
          <button id="qr-fullscreen" type="button" class="presentation-primary">Trình chiếu toàn màn hình</button>
          <form id="qr-control" method="post" action="${path}/${paused ? 'resume' : 'pause'}" data-pause-url="${path}/pause" data-resume-url="${path}/resume" class="inline-form">
            <input type="hidden" name="csrf" value="${h(csrf)}">
            <button class="secondary" type="submit">${paused ? 'Tiếp tục' : 'Tạm dừng'}</button>
          </form>
        </div>
        <p class="presentation-instruction">${microsoft ? 'Quét QR và nhập mã đang chiếu vào ô <strong>Mã điểm danh</strong> trong Microsoft Forms.' : 'Quét QR, điền thông tin và gửi trước khi mã đổi. Nếu hết giờ, hãy quét mã mới.'}</p>
      </div>
    </div>`;
  const close = session.closed_at ? '' : `<form method="post" action="${path}/close" class="inline-form">
    <input type="hidden" name="csrf" value="${h(csrf)}"><button class="secondary" type="submit">${microsoft ? 'Kết thúc chiếu QR' : 'Đóng điểm danh'}</button></form>`;
  const data = session.closed_at ? '' : `data-qr-url="${path}/qr" data-paused="${paused}"`;
  return page(session.title, `<section class="presentation" ${data}>
    <header class="presentation-banner"><h1>Điểm danh bằng QR đổi mỗi 60 giây</h1><p>${h(session.title)}</p></header>
    ${live}
    <footer class="presentation-footer"><a class="button secondary" href="${path}/${microsoft ? 'codes' : 'excel'}">${microsoft ? 'Tải Excel lịch sử mã' : 'Tải Excel'}</a>${close}</footer>
  </section>`, { admin: true, projector: !session.closed_at, presentation: true });
}
