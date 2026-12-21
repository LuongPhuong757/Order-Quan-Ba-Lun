// Đổi TÊN người dùng gõ ("bàn 5", "ncc tôm thảo", "hành lá") ra bản ghi có id.
//
// Người hỏi Claude không bao giờ biết id. Tool nhận tên, tự tra danh sách rồi khớp bỏ dấu +
// không phân biệt hoa thường. Khớp nhiều → báo các lựa chọn để Claude hỏi lại, KHÔNG tự chọn
// đại một cái (chọn nhầm NCC là báo sai công nợ).

export interface Named {
  id: string;
  name: string;
  code?: string;
}

export function normalizeVn(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** "bàn 5" khớp "Bàn 05": so số không có số 0 đứng đầu. */
function canonical(s: string): string {
  return normalizeVn(s).replace(/\b0+(\d)/g, '$1');
}

export function extractItems(data: unknown): Named[] {
  const arr = Array.isArray(data) ? data : ((data as { items?: unknown[] } | null)?.items ?? []);
  return arr.filter(
    (x): x is Named => !!x && typeof (x as Named).id === 'string' && typeof (x as Named).name === 'string',
  );
}

export function findByName(items: Named[], query: string, loai: string): Named {
  const q = canonical(query);
  if (!q) throw new Error(`Chưa nói ${loai} nào.`);
  const exact = items.filter((i) => canonical(i.name) === q || (i.code && canonical(i.code) === q));
  if (exact.length === 1) return exact[0];
  const partial = exact.length > 1 ? exact : items.filter((i) => canonical(i.name).includes(q));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    const names = partial.slice(0, 15).map((i) => i.name).join(', ');
    throw new Error(`Có nhiều ${loai} khớp "${query}": ${names}. Hỏi lại người dùng muốn cái nào.`);
  }
  const all = items.slice(0, 30).map((i) => i.name).join(', ');
  throw new Error(`Không thấy ${loai} "${query}". Một số ${loai} hiện có: ${all}.`);
}
