export * from './errors.js';
export * from './auth.js';
export * from './admin.js';
export * from './menu.js';
export * from './tables.js';
export * from './orders.js';
export * from './ship-fee.js';
export * from './public-store.js';
export * from './public-menu.js';
export * from './public-orders.js';
export * from './public-top-dishes.js';
export * from './public-otp.js';
export * from './admin-online-orders.js';
export * from './table-ordering.js';
// Danh mục hành chính — dữ liệu tĩnh, không phải hợp đồng zod như các file trên. Trang khách nên
// nhập thẳng '@order/schemas/vn-address' để 3.321 dòng dữ liệu không lọt vào bundle của app nào
// không dùng tới; ở đây chỉ để BE lấy chung một chỗ với phần còn lại.
export * from './vn-address.js';
export * from './payment-qr.js';
export * from './payment-code.js';
export * from './transfer-note.js';
export * from './vietqr-payload.js';
// Món tự thêm (khăn lạnh). Không có zod — ở đây vì đây là package DUY NHẤT mà cả apps/web
// lẫn apps/api đều đã khai phụ thuộc, xem docblock trong file.
export * from './auto-items.js';
export * from './auto-egg.js';
