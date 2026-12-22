import writeExcelFile from 'write-excel-file/node';

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function vietnamTime(date) {
  const values = Object.fromEntries(clock.formatToParts(date).map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

export async function attendanceWorkbook(rows) {
  const header = ['Họ và tên', 'MSSV', 'Email HUST', 'Thời gian điểm danh (UTC+7)']
    .map(value => ({ value, fontWeight: 'bold' }));
  const data = rows.map(row => [row.full_name, row.student_id, row.email, vietnamTime(row.submitted_at)]);
  return writeExcelFile([header, ...data], {
    sheet: 'Điểm danh', stickyRowsCount: 1, columns: [35, 17, 43, 33].map(width => ({ width })),
  }).toBuffer();
}

export async function microsoftCodesWorkbook(rows) {
  const header = ['Mã điểm danh', 'Có hiệu lực từ (UTC+7)', 'Hết hiệu lực (UTC+7)']
    .map(value => ({ value, fontWeight: 'bold' }));
  const dateCell = value => ({
    value: new Date(value.getTime() + 7 * 60 * 60 * 1000),
    type: Date,
    format: 'yyyy-mm-dd hh:mm:ss',
  });
  const data = rows.map(row => [row.attendance_code, dateCell(row.valid_from), dateCell(row.valid_until)]);
  return writeExcelFile([header, ...data], {
    sheet: 'Lịch sử mã', stickyRowsCount: 1, columns: [20, 29, 29].map(width => ({ width })),
  }).toBuffer();
}
