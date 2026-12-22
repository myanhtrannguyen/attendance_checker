# Điểm danh lớp học HUST

Giảng viên mở một buổi và chiếu mã QR đổi mỗi 60 giây. Sinh viên quét mã để mở form, nhập **họ tên, MSSV và email HUST**, rồi gửi. Hệ thống kiểm tra email trong danh sách khóa học và chỉ ghi một kết quả cho mỗi email và hồ sơ trình duyệt trong buổi. Giảng viên có thể đóng buổi và xuất Excel `.xlsx`.

Với chế độ **Mở điểm danh**, sinh viên phải gửi form trước khi mã QR đã quét đổi và trong khi buổi điểm danh còn mở. Form hiển thị số giây còn lại. Tải lại trang hoặc quét lại cùng mã giữ nguyên hạn gửi. Nếu hết giờ, sinh viên chưa điểm danh có thể quét mã mới để điền lại trên cùng trình duyệt. Đường dẫn form chỉ hoạt động trong trình duyệt đã quét mã hợp lệ. Email do sinh viên tự nhập nên việc đối chiếu CSV chỉ xác định địa chỉ có trong danh sách, chưa xác thực người đang dùng địa chỉ đó.

## 1. Chạy thử cục bộ

Cần Docker Desktop hoặc Docker Engine có Compose v2, và Node.js 24. Từ thư mục dự án, tạo cấu hình chạy cục bộ bằng lệnh dưới đây. Nếu đã có `.env.demo`, dùng file hiện tại và bổ sung `ADMIN_PASSWORD` nếu cần.

```sh
node --input-type=module - <<'JS'
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const password = randomBytes(24).toString('base64url');
const lines = [
  'NODE_ENV=development',
  'BASE_URL=http://127.0.0.1:8080',
  `APP_SECRET=${randomBytes(32).toString('base64url')}`,
  `ADMIN_PASSWORD=${randomBytes(32).toString('base64url')}`,
  `POSTGRES_PASSWORD=${password}`,
  `DATABASE_URL=postgresql://attendance:${password}@db:5432/attendance`,
  'GATEWAY_PORT=8080',
];
writeFileSync('.env.demo', `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
JS
docker compose --env-file .env.demo -p attendance-checker-demo up -d --build --wait
```

Mở `/admin` trên địa chỉ trong `BASE_URL`, rồi dùng mật khẩu `ADMIN_PASSWORD` từ `.env.demo`. Để thử quét bằng điện thoại, dùng địa chỉ HTTPS mà điện thoại truy cập được.

## 2. Nhập danh sách khóa học

Công cụ dùng cột `Email` trong CSV và bỏ qua các cột khác. CSV và form đều bỏ khoảng trắng ở hai đầu địa chỉ và chuyển thành chữ thường trước khi đối chiếu. Nếu sinh viên gõ `2` thay cho `@` ngay trước `sis.hust.edu.vn`, form sẽ đổi lại thành `@sis.hust.edu.vn` rồi kiểm tra danh sách. Công cụ nhập CSV kiểm tra địa chỉ trống, sai định dạng hoặc trùng trước khi cập nhật. CSV khóa học đã cung cấp có 3.462 địa chỉ hợp lệ.

```sh
csv_path="$HOME/Downloads/Danh sách sinh viên đã add vào daotao.ai.csv"
npm run roster:import -- --check "$csv_path"
docker compose --env-file .env.demo -p attendance-checker-demo run --rm -T --no-deps app \
  npm run roster:import -- - < "$csv_path"
```

Lệnh nhập thay toàn bộ danh sách được phép điểm danh trong một giao dịch. Kết quả đã ghi ở các buổi trước vẫn được giữ nguyên. Giữ CSV, file Excel và biến môi trường ngoài kho Git.

## 3. Đưa lên máy chủ HTTPS

1. Trỏ DNS về máy chủ. Cấu hình proxy HTTPS chuyển tiếp tới NGINX trên `127.0.0.1:8080`. Ví dụ dùng Caddy trên cùng máy, thay tên miền và mở cổng 80/443. [Tài liệu Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy)

   ```caddyfile
   diemdanh.example.edu.vn {
       reverse_proxy 127.0.0.1:8080
   }
   ```

2. Tạo `.env` từ `.env.example` và đặt `BASE_URL` đúng địa chỉ HTTPS. Sinh ba giá trị ngẫu nhiên độc lập cho `APP_SECRET`, `ADMIN_PASSWORD` và `POSTGRES_PASSWORD`. Dùng cùng giá trị `POSTGRES_PASSWORD` trong `DATABASE_URL`, và cùng một bộ biến trên mọi replica. Mật khẩu giảng viên chỉ dùng cho trang `/admin`.

   ```sh
   cp -n .env.example .env
   chmod 600 .env
   node -e 'for(let i=0;i<3;i++) console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
   ```

3. Khởi động Compose và nhập CSV như mục 2, bỏ `--env-file .env.demo -p attendance-checker-demo` khi chạy cấu hình thật.

   ```sh
   docker compose up -d --build --wait
   docker compose ps
   curl -fsS https://diemdanh.example.edu.vn/health/ready
   ```

4. Vào `/admin` và tạo buổi thử. Kiểm tra một email trong danh sách, một email ngoài danh sách, gửi lại từ cùng trình duyệt và gửi cùng email từ máy khác. Tải Excel và xác nhận họ tên, MSSV, email và thời gian UTC+7.

### Dùng Vercel

Bản production của lớp chạy tại [soict-shcd-20261.vercel.app](https://soict-shcd-20261.vercel.app). Dùng [trang giảng viên](https://soict-shcd-20261.vercel.app/admin) để mở buổi và chiếu mã cho sinh viên. Trên máy đã dùng để triển khai, cấu hình quản trị nằm trong `.env.vercel-production`.

Vercel hỗ trợ Fastify chạy trên Node.js. Cấu hình `BASE_URL`, `APP_SECRET`, `ADMIN_PASSWORD` và `DATABASE_URL` trong project. Dùng PostgreSQL riêng có endpoint pooled và chỉnh `DB_POOL_MAX` theo giới hạn kết nối của cơ sở dữ liệu. Từ máy quản trị có quyền truy cập PostgreSQL, chạy `npm run migrate` rồi `npm run roster:import -- "$csv_path"` với `DATABASE_URL` trỏ tới database của môi trường tương ứng. Kiểm tra `/health/ready`, `/admin` và luồng quét trên tên miền HTTPS đã đặt trong `BASE_URL`. [Fastify trên Vercel](https://vercel.com/docs/frameworks/backend/fastify) · [Pool kết nối trên Vercel](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package)

### Chiếu QR dẫn đến Microsoft Forms

Đặt `MICROSOFT_FORM_URL` bằng link nhận phản hồi của Form. Trong phần chỉnh sửa Microsoft Forms, thêm câu hỏi **Text** có tên **Mã điểm danh** và bật **Required**. Trên trang giảng viên, nhập tên buổi rồi bấm **Mở bằng Microsoft Forms**. Màn hình hiển thị QR và mã 6 ký tự cùng đổi sau mỗi 60 giây. Sinh viên quét QR và nhập mã đang chiếu vào Microsoft Forms. [Thêm câu hỏi trong Microsoft Forms](https://support.microsoft.com/en-us/forms/create-a-form-with-microsoft-forms)

**Tạm dừng** vô hiệu QR và kết thúc hiệu lực của mã hiện tại. **Tiếp tục** bắt đầu một chu kỳ 60 giây mới. **Kết thúc chiếu QR** dừng chuyển tiếp trên website. Cài đặt **Accept responses** hoặc **End date** trong Microsoft Forms quyết định khi nào khóa nhận bài qua link gốc. [Cài đặt thời gian nhận phản hồi](https://support.microsoft.com/en-us/forms/adjust-deadlines-and-settings-for-a-form-or-quiz)

Trong Microsoft Forms, bật **Only people in my organization can respond** và **Record name** để lấy tài khoản HUST. Nếu dùng Form cho một buổi, có thể bật **One response per person**. Giới hạn nhận phản hồi áp dụng cho cả Form. Tải bài nộp ở **Responses → Open in Excel** và tải **Excel lịch sử mã** từ màn hình chiếu của website. Đối chiếu email với danh sách lớp, rồi kiểm tra mã đã nhập và thời điểm hoàn tất có nằm từ lúc mã có hiệu lực đến trước lúc hết hiệu lực. File lịch sử dùng giờ Việt Nam (UTC+7). [Cài đặt người trả lời](https://support.microsoft.com/en-us/forms/choose-who-can-fill-out-a-form-or-quiz) · [Xuất Excel](https://support.microsoft.com/en-us/forms/view-results-of-your-form)

## 4. Kiểm thử tải 1.000–2.000 yêu cầu đồng thời

Trong cấu hình Compose, NGINX phân phối lưu lượng đến ba replica Node.js theo số kết nối đang hoạt động. Các replica đọc và ghi chung PostgreSQL, dùng tổng tối đa 36 kết nối theo cấu hình mặc định. Luồng mở đường dẫn QR dùng cookie đã ký và chưa cần truy vấn PostgreSQL. Cơ sở dữ liệu dùng chỉ mục duy nhất để ngăn hai request ghi cùng email hoặc hồ sơ trình duyệt vào cùng một buổi. [NGINX upstream](https://nginx.org/en/docs/http/ngx_http_upstream_module.html) · [Cấu hình pool PostgreSQL](https://node-postgres.com/guides/pool-sizing)

Chỉ chạy lệnh tạo email mô phỏng trên cơ sở dữ liệu thử riêng vì nó thay danh sách hiện tại. Kịch bản gửi từng đợt 2.000 yêu cầu quét mã, mở form, gửi và xem xác nhận, rồi kiểm tra email trùng, email ngoài danh sách và tải Excel. Đổi đối số cuối thành `1000` để chạy với 1.000 yêu cầu.

```sh
docker compose --env-file .env.demo -p attendance-checker-demo run --rm --no-deps app npm run demo:seed -- 2000
gateway_id=$(docker compose --env-file .env.demo -p attendance-checker-demo ps -q gateway)
docker run --rm --network "container:$gateway_id" --env-file .env.demo attendance-checker:local \
  node scripts/load-test.js http://127.0.0.1:8080 2000
```

Nếu máy đang công bố gateway qua cổng khác 8080, truyền thêm `-e LOAD_CONNECT_PORT=8080` vào `docker run` và dùng URL từ `BASE_URL`. Khi nghiệm thu, kiểm tra p95, tỷ lệ lỗi, số dòng PostgreSQL, số upstream trong log NGINX và chạy lại qua đường HTTPS của hạ tầng thật. Khi tăng số replica, tính lại tổng kết nối theo `số replica × DB_POOL_MAX` và để dư kết nối cho tác vụ quản trị.

Lần chạy cục bộ qua mạng Docker đạt 2.000/2.000 ở cả bốn đợt. P95 mở form là 1,42 giây và gửi là 0,92 giây. PostgreSQL ghi đúng 2.000 email duy nhất vào buổi thử.

Chạy các kiểm thử mã nguồn bằng `npm ci && npm test`.
