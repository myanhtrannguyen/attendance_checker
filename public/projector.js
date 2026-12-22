const projector = document.querySelector('[data-qr-url]');
const image = document.querySelector('#qr-image');
const status = document.querySelector('#qr-status');
const attendanceCode = document.querySelector('#attendance-code');
const countdown = document.querySelector('#qr-seconds');
const progress = document.querySelector('#qr-progress');
const control = document.querySelector('#qr-control');
const controlButton = control?.querySelector('button');
const fullscreen = document.querySelector('#qr-fullscreen');
let deadline = 0;
let loading = false;
let stopped = false;
let paused = projector.dataset.paused === 'true';
let changing = false;
let retryAt = 0;
let requestSequence = 0;

function hideCycle() {
  image.hidden = true;
  if (attendanceCode) attendanceCode.textContent = '······';
  if (countdown) countdown.textContent = '–';
  status.hidden = false;
  if (progress) progress.value = 0;
}

function showPauseState(isPaused) {
  paused = isPaused;
  if (control) {
    control.action = isPaused ? control.dataset.resumeUrl : control.dataset.pauseUrl;
    controlButton.textContent = isPaused ? 'Tiếp tục' : 'Tạm dừng';
  }
  if (isPaused) {
    hideCycle();
    status.textContent = 'QR đang tạm dừng.';
  }
}

function renderCountdown(now) {
  const seconds = Math.max(0, (deadline - now) / 1000);
  if (progress) progress.value = seconds;
  if (countdown) {
    const number = String(Math.ceil(seconds));
    if (countdown.textContent !== number) countdown.textContent = number;
    if (!status.hidden) {
      status.textContent = 'Đang tải mã QR…';
      status.hidden = true;
    }
  } else {
    const text = `${Math.ceil(seconds)} giây nữa đổi mã`;
    if (status.textContent !== text) status.textContent = text;
  }
}

async function refresh() {
  const sequence = ++requestSequence;
  loading = true;
  const started = performance.now();
  try {
    const response = await fetch(projector.dataset.qrUrl);
    if (sequence !== requestSequence) return;
    if ([401, 403, 404, 410].includes(response.status)) {
      stopped = true;
      hideCycle();
      if (controlButton) controlButton.disabled = true;
      status.textContent = response.status === 410 ? 'Buổi điểm danh đã đóng.' : 'Mở lại trang để đăng nhập.';
      return;
    }
    if (!response.ok) throw new Error('Không tải được QR');
    const qr = await response.json();
    if (sequence !== requestSequence) return;
    showPauseState(qr.paused === true);
    if (paused) return;
    deadline = performance.now() + Math.max(0, qr.remainingMs - (performance.now() - started));
    if (deadline <= performance.now()) return hideCycle();
    image.src = qr.image;
    image.hidden = false;
    if (attendanceCode) attendanceCode.textContent = qr.attendanceCode;
    renderCountdown(performance.now());
  } catch {
    if (sequence !== requestSequence) return;
    hideCycle();
    status.textContent = 'Đang kết nối lại…';
    retryAt = performance.now() + 1500;
  } finally {
    if (sequence === requestSequence) loading = false;
  }
}

function tick() {
  if (stopped || changing || paused) return;
  const now = performance.now();
  if (now >= deadline) {
    hideCycle();
    if (!loading && now >= retryAt) void refresh();
  } else {
    renderCountdown(now);
  }
}

control?.addEventListener('submit', async event => {
  event.preventDefault();
  if (changing || stopped) return;
  changing = true;
  requestSequence++;
  controlButton.disabled = true;
  hideCycle();
  status.textContent = 'Đang cập nhật QR…';
  deadline = 0;
  try {
    const response = await fetch(control.action, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams(new FormData(control)),
    });
    if (!response.ok) throw new Error('Không cập nhật được QR');
    await refresh();
  } catch {
    await refresh();
  } finally {
    changing = false;
    if (!stopped) controlButton.disabled = false;
  }
});

if (fullscreen) {
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await projector.requestFullscreen();
    } catch {
      fullscreen.textContent = 'Dùng chế độ toàn màn hình của trình duyệt';
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? 'Thoát toàn màn hình' : 'Trình chiếu toàn màn hình';
  });
}

void refresh();
setInterval(tick, 200);
