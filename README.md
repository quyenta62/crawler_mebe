# crawler-mebe — Facebook Group Crawler (Phase 1 POC)

POC kiểm tra khả năng đọc các bài viết **đang hiển thị** trong một Facebook Group bằng Playwright,
in ra terminal và lưu vào `output/posts.json`.

```text
Facebook Group → Playwright (Chromium) → Extract posts → terminal + output/posts.json
```

Thiết kế kỹ thuật, luồng xử lý và rủi ro: [docs/CRAWLER.md](docs/CRAWLER.md).

## Phase 2 — Laravel app

Ứng dụng web quản lý groups/posts là project riêng ở `../web_mebe` (cùng cấp với thư mục này), xem
`../web_mebe/README.md`. Crawler này được Laravel gọi lại, không cần sửa.

> Phase 1 không có database, API, frontend, queue hay scheduler.

## Yêu cầu

- Ubuntu (đã thử trên 24.04), Node.js >= 20, npm
- Có màn hình (X11/Wayland) nếu chạy headed mode, là chế độ mặc định

## 1. Cài dependencies

```bash
npm install
```

## 2. Cài Playwright browser

```bash
npx playwright install chromium
# Nếu Chromium báo thiếu thư viện hệ thống:
sudo npx playwright install-deps chromium
```

## 3. Cấu hình

```bash
cp .env.example .env
```

Các biến chính trong `.env`:

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `HEADLESS` | `false` | `false` = hiện browser (dev), `true` = chạy ngầm (production) |
| `MAX_POSTS` | `30` | Số bài tối đa (1–200) |
| `MAX_SCROLLS` | `15` | Số lần scroll tối đa (0–100) |
| `STALL_SCROLLS` | `3` | Dừng khi chừng này lần scroll liên tiếp không có bài mới |
| `SCROLL_DELAY_MS` | `2500` | Thời gian chờ sau mỗi lần scroll |
| `NAV_TIMEOUT_MS` | `45000` | Timeout khi mở trang |
| `NAV_RETRIES` | `3` | Số lần thử khi lỗi mạng |
| `CRAWL_TIMEOUT_MS` | `180000` | Tổng thời gian tối đa của một lần crawl |
| `FEED_SORT` | `chronological` | `chronological` (bài mới nhất) hoặc `default` |
| `STORAGE_STATE_PATH` | `storage/facebook-state.json` | File session Facebook |
| `OUTPUT_PATH` | `output/posts.json` | File JSON kết quả |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

## 4. Tạo Facebook session

Crawler **không bao giờ** nhận username/password. Bạn tự đăng nhập trong browser do Playwright mở,
sau đó session (cookie) được lưu lại:

```bash
npm run login
```

1. Một cửa sổ Chromium mở trang đăng nhập Facebook.
2. Đăng nhập bằng tay (kể cả 2FA nếu có). Nên dùng tài khoản riêng cho việc crawl.
3. Khi đăng nhập xong, script tự phát hiện và lưu session vào `storage/facebook-state.json`
   (quyền `600`), rồi đóng browser. Script chờ tối đa 5 phút (`LOGIN_TIMEOUT_MS`).

`storage/`, `.env` và `output/` đã nằm trong `.gitignore`. **Không commit hoặc chia sẻ file session**:
nó có giá trị như mật khẩu.

Không có session thì crawler vẫn thử truy cập group ở chế độ chưa đăng nhập. Thực tế (10/2026) Facebook
chỉ cho người chưa đăng nhập thấy 1–4 bài rồi hiện dialog đăng nhập; một số group public không hiện
gì cả. Crawler **không** đóng dialog đó: nó lưu các bài đã đọc được, rồi thoát với `LOGIN_REQUIRED`
(exit 3) và yêu cầu chạy `npm run login`.

## 5. Chạy crawler

```bash
npm run crawl -- 123456789
npm run crawl -- https://www.facebook.com/groups/123456789
npm run crawl -- https://www.facebook.com/groups/ten-nhom/
```

Group dạng tên (slug) phải truyền bằng URL; chỉ group ID dạng số mới truyền trực tiếp được.
`npm run crawl` tự build TypeScript trước khi chạy. Log ghi ra stderr, kết quả ghi ra stdout.

Ví dụ output:

```text
Starting Facebook crawler...

Group: 123456789

Posts found: 23

----------------------------------------
Post ID: 123456789_987654321
Author: Nguyen Van A
Posted at: 2026-10-07 10:30:00
URL: https://www.facebook.com/groups/123456789/posts/987654321/
Images: 2
Content:
Pass lại xe đẩy cho bé, còn rất mới...
----------------------------------------

Crawl completed.

Posts found: 23
Saved to: output/posts.json
```

Kết quả JSON ở `output/posts.json`:

```json
[
  {
    "post_id": "123456789_987654321",
    "group_id": "123456789",
    "author_name": "Nguyen Van A",
    "content": "Pass lại xe đẩy cho bé, còn rất mới...",
    "post_url": "https://www.facebook.com/groups/123456789/posts/987654321/",
    "posted_at": "2026-10-07T10:30:00+07:00",
    "image_urls": [
      "https://scontent.fhan2-1.fna.fbcdn.net/v/t39.30808-6/....jpg?...&oe=...",
      "https://scontent.fhan2-1.fna.fbcdn.net/v/t39.30808-6/....jpg?...&oe=..."
    ]
  }
]
```

Field không lấy được sẽ là `null`. `posted_at` theo ISO 8601 có múi giờ; terminal hiển thị giờ local.
`post_id` có dạng `{group_id}_{post_id}`. Các bài "nổi bật" (được admin ghim) thường có `posted_at: null`
vì Facebook không gửi thời gian cho khu vực này.
`image_urls` là danh sách link ảnh của bài (tối đa 10, `[]` nếu không có). Đây là link CDN có chữ ký của
Facebook và **tự hết hạn** sau một thời gian (tham số `oe`); muốn ảnh mới thì crawl lại.

### Những bài bị bỏ qua

Crawler **không đưa vào kết quả** (terminal, `posts.json`) các bài sau:

| Loại | Cách nhận biết |
| --- | --- |
| Bài share từ bài viết khác | JSON của Facebook có `attached_story` (bài gốc được chia sẻ) |
| Bài chứa link | Nội dung có URL (`https://…`, `www.…`, hoặc dạng `shopee.vn/abc`, `bit.ly/x`, `zalo.me/…`), hoặc Facebook đánh dấu link ngoài (`ExternalUrl`, link preview), hoặc bài có link dẫn ra ngoài Facebook |
| Bài trùng nội dung | Cùng nội dung chữ với một bài **đứng trước** trong lần crawl này (không phân biệt hoa/thường, dấu câu, emoji, khoảng trắng; **có** phân biệt dấu tiếng Việt). Giữ bài đầu tiên (mới nhất khi `FEED_SORT=chronological`). Bài không có chữ (chỉ ảnh) không bao giờ bị coi là trùng |

`MAX_POSTS` đếm theo số bài **còn lại sau khi lọc**, nên có thể cần nhiều lần scroll hơn (vẫn bị chặn bởi
`MAX_SCROLLS` và `CRAWL_TIMEOUT_MS`). Log cuối lần crawl có `sharedPostsSkipped`, `linkPostsSkipped`,
`duplicateContentSkipped`. Chỉ lọc trong **một lần crawl**: crawler không có database nên không so với các
lần crawl trước hoặc group khác (việc đó do web_mebe ẩn bài trùng khi hiển thị).

## 6. Thay đổi số bài tối đa

Trong `.env`: `MAX_POSTS=50`, hoặc khi chạy:

```bash
npm run crawl -- 123456789 --max-posts 50
```

## 7. Thay đổi số lần scroll tối đa

Trong `.env`: `MAX_SCROLLS=25`, hoặc khi chạy:

```bash
npm run crawl -- 123456789 --max-scrolls 25
```

Các flag khác: `--headless`, `--headed`, `--output <file>`, `--timeout <ms>`. Flag ưu tiên hơn `.env`.
Xem tất cả: `npm run crawl -- --help`.

## 8. Xử lý lỗi login/session

| Thông báo / exit code | Nguyên nhân | Cách xử lý |
| --- | --- | --- |
| `LOGIN_REQUIRED` (exit 3) | Chưa có session, session hết hạn, hoặc Facebook bắt đăng nhập | Chạy lại `npm run login` |
| `CHECKPOINT` (exit 4) | Facebook yêu cầu xác minh bảo mật / CAPTCHA | Mở Facebook bằng browser thường, tự xác minh, rồi `npm run login`. Crawler **không** vượt qua checkpoint/CAPTCHA |
| `GROUP_UNAVAILABLE` (exit 5) | Group private mà tài khoản chưa tham gia, group bị xoá, hoặc ID sai | Kiểm tra lại ID/URL, quyền truy cập |
| `TIMEOUT` (exit 6) | Quá `CRAWL_TIMEOUT_MS` | Tăng timeout hoặc giảm `MAX_SCROLLS` |
| `INVALID_INPUT` (exit 2) | Group ID/URL hoặc config không hợp lệ | Xem `--help` |

Khi lỗi, crawler lưu screenshot và HTML của trang vào `output/debug/` để chẩn đoán. Các file này có thể
chứa dữ liệu cá nhân và nằm trong `.gitignore`.

Muốn đăng nhập lại từ đầu: xoá `storage/facebook-state.json` rồi chạy `npm run login`.

## Phát triển

```bash
npm run build   # TypeScript build → dist/
npm run lint    # ESLint
npm test        # Unit test parser/extractor/args (không cần Facebook)
```
