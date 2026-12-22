import { loadConfig } from '../src/config.js';
import { replaceRoster } from '../src/roster.js';
import { createPool } from '../src/store.js';

const config = loadConfig();
if (!config.localDevelopment) throw new Error('Chỉ tạo dữ liệu thử trên bản phát triển cục bộ');
const count = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(count) || count < 1 || count > 10_000) throw new Error('Số tài khoản thử nằm trong khoảng 1–10000');

const emails = Array.from({ length: count }, (_, index) => `student${index + 1}@example.test`);
const pool = createPool(config.database);
try {
  await replaceRoster(pool, emails);
  console.log(`Đã tạo ${count} email điểm danh giả lập.`);
} finally {
  await pool.end();
}
