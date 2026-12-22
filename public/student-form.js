const form = document.querySelector('form[data-remaining-ms]');
const countdown = document.querySelector('#form-countdown');
const expired = document.querySelector('#form-expired');
const submit = form.querySelector('button[type="submit"]');
const navigation = performance.getEntriesByType('navigation')[0];
const deadline = (navigation?.responseStart || performance.now()) + Number(form.dataset.remainingMs);

function updateCountdown() {
  const seconds = Math.ceil((deadline - performance.now()) / 1000);
  if (seconds <= 0) {
    countdown.hidden = true;
    expired.hidden = false;
    submit.disabled = true;
    return false;
  }
  const text = `Còn ${seconds} giây để gửi điểm danh.`;
  if (countdown.textContent !== text) countdown.textContent = text;
  return true;
}

const timer = setInterval(() => {
  if (!updateCountdown()) clearInterval(timer);
}, 200);
form.addEventListener('submit', event => {
  if (!updateCountdown()) event.preventDefault();
});
window.addEventListener('pageshow', updateCountdown);
document.addEventListener('visibilitychange', updateCountdown);
updateCountdown();
