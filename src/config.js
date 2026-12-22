export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Thiếu cấu hình ${name}`);
  return value;
}

function integer(value, fallback, min, max, name) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${name} phải là số nguyên từ ${min} đến ${max}`);
  }
  return number;
}

export function databaseConfig(env = process.env) {
  return {
    connectionString: required(env, 'DATABASE_URL'),
    max: integer(env.DB_POOL_MAX, 12, 1, 100, 'DB_POOL_MAX'),
    connectionTimeoutMillis: 5000,
    statement_timeout: 7000,
    idleTimeoutMillis: 30_000,
  };
}

function microsoftFormUrl(value) {
  if (!value?.trim()) return null;
  const url = new URL(value.trim());
  const formsHosts = ['forms.cloud.microsoft', 'forms.office.com'];
  if (url.protocol !== 'https:' || !formsHosts.includes(url.hostname) || url.port || url.username || url.password || url.pathname === '/') {
    throw new Error('MICROSOFT_FORM_URL phải là đường dẫn nhận phản hồi Microsoft Forms qua HTTPS');
  }
  return url.href;
}

export function loadConfig(env = process.env) {
  const base = new URL(required(env, 'BASE_URL'));
  if (base.href !== `${base.origin}/` || base.username || base.password) {
    throw new Error('BASE_URL phải chỉ chứa giao thức, hostname và cổng');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (!(base.protocol === 'https:' || (base.protocol === 'http:' && loopback))) {
    throw new Error('BASE_URL cần HTTPS trên tên miền công khai');
  }
  const secret = required(env, 'APP_SECRET');
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret) || Buffer.from(secret, 'base64url').length !== 32) {
    throw new Error('APP_SECRET phải chứa 32 byte ngẫu nhiên mã hóa base64url');
  }
  const adminPassword = required(env, 'ADMIN_PASSWORD');
  if (!/^[A-Za-z0-9_-]{32,86}$/.test(adminPassword) || adminPassword === secret) {
    throw new Error('ADMIN_PASSWORD cần là chuỗi base64url ngẫu nhiên độc lập với APP_SECRET');
  }

  return {
    origin: base.origin,
    secureCookies: base.protocol === 'https:',
    secret: Buffer.from(secret, 'base64url'),
    adminPassword,
    microsoftFormUrl: microsoftFormUrl(env.MICROSOFT_FORM_URL),
    localDevelopment: loopback && env.NODE_ENV === 'development',
    port: integer(env.PORT, 3000, 1, 65535, 'PORT'),
    host: env.HOST || (loopback ? '127.0.0.1' : '0.0.0.0'),
    database: databaseConfig(env),
  };
}
