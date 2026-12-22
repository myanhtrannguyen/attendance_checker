import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { databaseConfig } from '../src/config.js';
import { readRoster, replaceRoster } from '../src/roster.js';
import { createPool } from '../src/store.js';

const args = process.argv.slice(2);
const check = args[0] === '--check';
const paths = check ? args.slice(1) : args;

try {
  if (paths.length !== 1) throw new Error('Cách dùng: npm run roster:import -- [--check] danh-sach.csv');
  const [path] = paths;
  const roster = readRoster(await (path === '-' ? buffer(process.stdin) : readFile(path)));
  if (check) {
    console.log(`Danh sách có ${roster.length} email hợp lệ.`);
  } else {
    const pool = createPool(databaseConfig());
    try {
      await replaceRoster(pool, roster);
      console.log(`Đã nhập ${roster.length} email được phép điểm danh.`);
    } finally {
      await pool.end();
    }
  }
} catch (error) {
  console.error(error.code ? `Nhập danh sách thất bại (${error.code}). Kiểm tra tệp đầu vào và cấu hình cơ sở dữ liệu.` : error.message);
  process.exitCode = 1;
}
