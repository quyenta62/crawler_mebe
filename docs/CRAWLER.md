# Facebook Group Crawler — Thiết kế kỹ thuật (Phase 1 POC)

Tài liệu này mô tả phân tích yêu cầu, kiến trúc, luồng xử lý và các rủi ro kỹ thuật
của crawler Phase 1. Hướng dẫn cài đặt và sử dụng nằm ở [README.md](../README.md).

## 1. Phân tích yêu cầu

| Yêu cầu | Cách đáp ứng |
| --- | --- |
| Mở Facebook bằng browser automation | Playwright + Chromium, mặc định headed (`HEADLESS=false`) |
| Dùng session đã đăng nhập nếu cần | `npm run login` mở browser để **người dùng tự đăng nhập**, sau đó lưu Playwright storage state vào `storage/facebook-state.json` |
| Không hard-code credential | Code không bao giờ nhận username/password; chỉ đọc file storage state |
| Không commit session | `storage/`, `.env`, `output/` nằm trong `.gitignore`; file state được ghi với quyền `600` |
| Gặp login/checkpoint/CAPTCHA thì dừng | `session-guard.ts` phát hiện và ném lỗi có kiểu rõ ràng (`LoginRequiredError`, `CheckpointError`), exit code riêng |
| Input là Group ID hoặc URL | `cli/args.ts` chấp nhận `123456789`, `https://www.facebook.com/groups/123456789`, `.../groups/ten-nhom/` |
| Chỉ crawl bài đang hiển thị, 20–50 bài | Scroll có giới hạn `MAX_POSTS`, `MAX_SCROLLS`, `CRAWL_TIMEOUT_MS`, dừng sớm khi nhiều lần scroll liên tiếp không có bài mới |
| Extract post ID, group ID, author, content, URL, posted time | Hai nguồn dữ liệu (xem mục 3), gộp theo post ID |
| In ra terminal và lưu JSON | `output/terminal-printer.ts` và `output/json-writer.ts` → `output/posts.json` |
| Bỏ qua bài share, bài chứa link, bài trùng nội dung (2026-12-08) | `PostStore.resolve()` lọc trên dữ liệu đã gộp, xem mục 3.4 |
| Timeout, retry, error handling, logging, dedupe | `utils/retry.ts`, `utils/logger.ts`, `PostStore` dedupe theo post ID, deadline toàn cục |

Ngoài phạm vi Phase 1: database, Laravel, frontend, API, queue, scheduler, crawl toàn bộ lịch sử group.

## 2. Kiến trúc

```text
src/
├── index.ts                     # CLI entry: npm run crawl -- <group>
├── login.ts                     # CLI entry: npm run login (tạo session thủ công)
├── cli/
│   └── args.ts                  # Parse group ID/URL + các flag --max-posts ...
├── config/
│   └── config.ts                # Đọc .env, validate, giới hạn cứng
├── facebook/
│   ├── types.ts                 # FacebookPost, PostCandidate, PostSnapshot, GroupRef
│   ├── errors.ts                # LoginRequiredError, CheckpointError, GroupUnavailableError ...
│   ├── selectors.ts             # Toàn bộ selector DOM tập trung một chỗ
│   ├── browser.ts               # Launch Chromium, nạp/lưu storage state
│   ├── session-guard.ts         # Phát hiện login wall / checkpoint / CAPTCHA / group không truy cập được
│   ├── group.ts                 # Điều hướng tới group, vòng lặp scroll, thu thập bài
│   ├── post-store.ts            # Dedupe + gộp dữ liệu từ nhiều nguồn theo post ID + lọc bài (share/link/trùng nội dung)
│   ├── post-filter.ts           # Hàm thuần: containsLink(), contentFingerprint()
│   ├── post-parser.ts           # FacebookPostParser: parse DOM snapshot của một bài
│   └── graphql-extractor.ts     # Trích Story từ JSON Facebook (GraphQL + JSON nhúng trong HTML)
├── output/
│   ├── json-writer.ts           # Ghi output/posts.json (ghi atomic)
│   ├── debug-dump.ts            # Screenshot + HTML khi lỗi → output/debug/
│   └── terminal-printer.ts      # In bài viết ra terminal
└── utils/
    ├── logger.ts                # Logger có level + timestamp
    ├── retry.ts                 # Retry có backoff cho lỗi mạng
    └── time.ts                  # Định dạng thời gian
test/                            # Unit test cho parser/extractor/args (node:test)
```

Phân tách trách nhiệm:

- **Browser/session**: `browser.ts`, `login.ts` — chỉ biết launch browser và đọc/ghi storage state.
- **Navigation**: `group.ts` — điều hướng, scroll, gọi guard, gọi parser. Không chứa logic parse.
- **Extraction/parsing**: `post-parser.ts`, `graphql-extractor.ts` — hàm thuần (pure), nhận dữ liệu
  thô và trả về `PostCandidate`. Không phụ thuộc Playwright nên unit test được bằng fixture.
- **Types**: `types.ts`, `errors.ts`.
- **CLI**: `index.ts`, `cli/args.ts`.
- **Logging/output**: `utils/logger.ts`, `output/*`.

## 3. Chiến lược extract dữ liệu

Facebook dùng class CSS bị obfuscate và thay đổi thường xuyên, vì vậy crawler **không dùng class CSS**.
Thay vào đó có hai nguồn dữ liệu độc lập, kết quả được gộp theo post ID:

### 3.1 Nguồn A — JSON của Facebook (`graphql-extractor.ts`)

Khi render group, Facebook nhúng dữ liệu bài viết vào các thẻ `<script type="application/json">`
trong HTML ban đầu, và khi scroll thì tải thêm qua `POST /api/graphql/`. Crawler chỉ **đọc** dữ liệu
mà browser đã nhận được một cách bình thường (lắng nghe response, không tự gửi request).

Extractor duyệt đệ quy cây JSON, tìm object có `__typename === "Story"` và `post_id`, rồi lấy:

| Field | Đường dẫn ưu tiên (có fallback tìm sâu) |
| --- | --- |
| post ID | `post_id` |
| URL | `url` / `permalink_url` |
| author | `actors[0].name` |
| content | `message.text` hoặc `comet_sections.content.story.message.text` |
| posted time | `creation_time` (unix seconds) |
| group ID | `to.id` khi `to.__typename === "Group"` |
| ảnh | `attachments[].styles.attachment`: `media.photo_image.uri` (1 ảnh), `all_subattachments.nodes[].media.image.uri` (album); ưu tiên `photo_image` → `image` → `viewer_image`; dedupe theo media `id`; tối đa 10; chỉ host `*.fbcdn.net`; bỏ `profile_picture` và `attached_story` |

Nguồn này cho thời gian chính xác và nội dung đầy đủ (không bị cắt "Xem thêm"). Việc duyệt sâu
(thay vì đường dẫn cố định) giúp chịu được việc Facebook đổi cấu trúc lồng nhau. Các nhánh
`attached_story` (bài được share), `feedback`, comment bị bỏ qua để không lẫn dữ liệu.

### 3.2 Nguồn B — DOM (`post-parser.ts`)

Mỗi bài trong feed (`[role="feed"] > div`, fallback `[role="article"]` cấp cao nhất) được chụp thành một
`PostSnapshot` thuần dữ liệu (danh sách link, heading, các khối text `dir="auto"`, khối message).
`FacebookPostParser` xử lý snapshot đó ở phía Node:

```text
FacebookPostParser
    ├── extractPostId()    # từ href /groups/{g}/posts/{id}, /permalink/{id}, story_fbid=, multi_permalinks=
    ├── extractAuthor()    # link profile đầu tiên trong heading (h2/h3/h4/strong)
    ├── extractContent()   # [data-ad-preview="message"] → fallback khối dir="auto" dài nhất
    ├── extractPostUrl()   # chuẩn hoá thành https://www.facebook.com/groups/{g}/posts/{id}/
    └── extractPostedAt()  # chỉ khi có thời gian tuyệt đối; text tương đối ("2 giờ") → null
```

Mọi selector nằm trong `selectors.ts`; khi Facebook đổi DOM chỉ cần sửa file này và/hoặc parser.

### 3.3 Gộp dữ liệu (`post-store.ts`)

- Khoá: post ID dạng số. Output `post_id` = `{group_id}_{post_id}` (giống định dạng Graph API).
- Field nào nguồn A có thì ưu tiên nguồn A; thiếu thì lấy từ nguồn B.
- Bài trùng (cùng post ID) chỉ giữ một bản → **duplicate detection trong một lần crawl**.
- Bài có URL thuộc group khác (ví dụ bài được share) bị loại.
- Khối DOM không xác định được post ID bị bỏ qua và được đếm trong log.

### 3.4 Bài bị bỏ qua (`post-store.ts`, `post-filter.ts`)

Lọc diễn ra trên bài **đã gộp** JSON + DOM (vì nội dung đầy đủ / cờ link / cờ share có thể chỉ có ở JSON đến
sau). Thứ tự: share → link → trùng nội dung; bài bị loại không được đưa vào bộ nhớ "đã thấy nội dung".

| Luật | Tín hiệu |
| --- | --- |
| Share | JSON: Story có `attached_story` là object (nhánh này vốn không được duyệt vào nên bài gốc không thành bài riêng). **DOM không nhận ra share**, chỉ JSON |
| Link | (a) regex trong `content`: `scheme://…`, `www.x.y`, tên miền trần với TLD trong danh sách (`com net org vn info me io ly gl be …`); email không tính. (b) JSON có node `__typename: "ExternalUrl"` trong bài (link trong message hoặc thẻ link preview), không tính comment. (c) DOM có `<a>` dẫn ra ngoài Facebook (`l.facebook.com` hoặc host khác `facebook.com/fb.com/messenger.com/fbcdn.net`) |
| Trùng nội dung | `contentFingerprint()`: NFC → chữ thường → chỉ giữ chữ + số (kể cả dấu tiếng Việt), gộp khoảng trắng. Giữ bài đứng trước. Nội dung rỗng → không so sánh |

Cờ `isShare`/`hasLink` được OR khi cùng một bài xuất hiện nhiều lần hoặc từ hai nguồn. `PostStore.size` là
số bài còn lại sau lọc (dùng cho `MAX_POSTS`); `PostStore.seen` là số bài đã thấy, dùng để phát hiện
`STALL_SCROLLS` và login wall (một đoạn feed toàn bài bị lọc vẫn là "có tiến triển").

**Giới hạn đã biết:**
- Tên field `attached_story`/`ExternalUrl` là cấu trúc nội bộ của Facebook, được dựng theo fixture chứ chưa
  đối chiếu trên JSON thật; nếu Facebook đổi tên thì share/link-từ-JSON sẽ không còn bị loại (link trong chữ
  và link DOM vẫn hoạt động).
- Link bị cắt hiển thị trong DOM ("shopee.vn › …") vẫn khớp regex; link nằm trong ảnh thì không.
- Tên miền trần chỉ nhận TLD trong danh sách để tránh nhận nhầm "ạ.Com" hay email; link dùng TLD khác mà
  không có `http(s)://`/`www.` sẽ lọt, trừ khi JSON/DOM đánh dấu link.
- Lọc chỉ trong một lần crawl; trùng nội dung giữa các lần crawl/group do web_mebe xử lý khi hiển thị (`content_hash`, xem `web_mebe/docs/DATABASE.md`).

## 4. Luồng xử lý

```text
parse CLI args + config
  → launch Chromium (nạp storage state nếu có)
  → goto https://www.facebook.com/groups/{group}/?sorting_setting=CHRONOLOGICAL   (retry khi lỗi mạng)
  → session guard: login redirect? checkpoint? CAPTCHA? group private/unavailable?  → lỗi rõ ràng, dừng
  → đợi [role="feed"]
  → lặp (scroll ≤ MAX_SCROLLS, bài < MAX_POSTS, chưa quá CRAWL_TIMEOUT_MS):
        snapshot các bài trong DOM → FacebookPostParser
        gộp Story từ JSON đã nhận (PostStore lọc share / link / trùng nội dung)
        guard lại (login dialog xuất hiện giữa chừng → dừng scroll)
        scroll, chờ SCROLL_DELAY_MS (+ jitter)
        nếu STALL_SCROLLS lần liên tiếp không có bài mới → dừng
  → cắt còn MAX_POSTS bài (đã lọc) → in terminal → ghi output/posts.json
  → khi lỗi: chụp screenshot + HTML vào output/debug/ để chẩn đoán
```

Exit code: `0` thành công, `1` lỗi chung, `2` input/config sai, `3` cần đăng nhập / session hết hạn,
`4` checkpoint/CAPTCHA, `5` group không truy cập được, `6` quá timeout.

## 5. Các giới hạn an toàn

| Biến | Mặc định | Giới hạn cứng |
| --- | --- | --- |
| `MAX_POSTS` | 30 | 1–200 |
| `MAX_SCROLLS` | 15 | 0–100 |
| `STALL_SCROLLS` | 3 | 1–20 |
| `SCROLL_DELAY_MS` | 2500 | 500–30000 |
| `NAV_TIMEOUT_MS` | 45000 | 5000–180000 |
| `CRAWL_TIMEOUT_MS` | 180000 | 10000–1800000 |
| `NAV_RETRIES` | 3 | 1–5 |

Vòng lặp scroll luôn bị chặn bởi cả ba điều kiện `MAX_SCROLLS`, `MAX_POSTS`, deadline. Ngoài ra có
một timer cứng: quá deadline thì đóng browser và thoát với exit code 6.

## 6. Rủi ro kỹ thuật

1. **DOM thay đổi liên tục.** Facebook đổi cấu trúc DOM và class thường xuyên; selector có thể hỏng
   bất cứ lúc nào. Giảm thiểu: không dùng class, dùng `role`/`aria`/pattern href, hai nguồn dữ liệu,
   selector tập trung, unit test parser bằng fixture, dump HTML khi lỗi.
2. **Cấu trúc JSON nội bộ không phải API công khai.** Tên field (`post_id`, `creation_time`,
   `comet_sections`...) có thể đổi mà không báo trước. Giảm thiểu: duyệt sâu thay vì đường dẫn cố định,
   có DOM làm fallback.
3. **Người chưa đăng nhập bị giới hạn.** Với người chưa đăng nhập, Facebook thường chỉ hiện vài bài
   hoặc hiện popup bắt đăng nhập. Crawler **không** đóng popup hay lách giới hạn này; nó dừng và báo cần
   chạy `npm run login`.
4. **Checkpoint / CAPTCHA / khoá tài khoản.** Hành vi tự động có thể kích hoạt cơ chế bảo mật và khoá
   tạm thời tài khoản dùng để crawl. Crawler dừng ngay khi gặp. Khuyến nghị dùng tài khoản riêng cho
   việc crawl, tần suất thấp, delay giữa các lần scroll.
5. **Điều khoản sử dụng.** Thu thập dữ liệu tự động có thể vi phạm Điều khoản của Facebook, kể cả với
   group public. Dữ liệu bài viết chứa thông tin cá nhân (tên, nội dung) → cần cân nhắc pháp lý (ví dụ
   Nghị định 13/2023/NĐ-CP về bảo vệ dữ liệu cá nhân) trước khi dùng thật.
6. **Session hết hạn.** Cookie trong storage state hết hạn hoặc bị Facebook vô hiệu → cần đăng nhập
   lại. Crawler phát hiện redirect về `/login` và trả exit code 3.
7. **Bảo mật file session.** `storage/facebook-state.json` tương đương mật khẩu (chứa cookie đăng nhập).
   Không commit, không chia sẻ, quyền file `600`.
8. **Thời gian bài viết.** DOM thường chỉ có thời gian tương đối ("2 giờ", "Hôm qua"), đôi khi bị
   Facebook xáo ký tự. Thời gian chính xác chỉ có khi nguồn JSON đọc được `creation_time`; nếu không thì
   `posted_at = null` (không đoán).
9. **Nội dung bị cắt / bài không có text.** Bài dài bị cắt "Xem thêm" trong DOM; bài chỉ có ảnh/video
   có `content` rỗng. Nguồn JSON thường có full text.
10. **Link bài viết lazy.** Facebook có lúc chỉ gắn `href` thật cho link thời gian khi rê chuột. Crawler
    hover nhẹ các link này trước khi snapshot; nếu vẫn không có thì dựa vào nguồn JSON.
11. **Feed ảo hoá.** Bài cũ có thể bị gỡ khỏi DOM khi scroll xa; vì vậy crawler snapshot sau mỗi lần
    scroll thay vì chỉ một lần ở cuối.
12. **Ngôn ngữ giao diện.** Text nhận diện (ví dụ "Xem thêm", "This content isn't available") phụ thuộc
    ngôn ngữ tài khoản; crawler hỗ trợ tiếng Việt và tiếng Anh, ưu tiên dấu hiệu không phụ thuộc ngôn
    ngữ (URL, `input[name="pass"]`, `role`).

13. **Bài nổi bật (featured/highlight).** Facebook hiển thị vài bài được admin ghim ở đầu group. Đây là
    bài thật của group (URL dạng `/groups/{g}/permalink/{id}/`) nhưng JSON của khu vực này không có
    `creation_time` → `posted_at = null`. Chúng thường đứng đầu output.
14. **Nội dung có định dạng.** `message.text` có thể chứa ký hiệu định dạng của Facebook (ví dụ `**đậm**`,
    `[text](url)`). Crawler giữ nguyên text gốc, không chuyển đổi.
15. **Headless.** Ở headless, Chromium gửi User-Agent `HeadlessChrome`. Crawler không giả mạo User-Agent;
    nếu Facebook đối xử khác với headless thì dùng headed mode.

## 7. Kết quả kiểm thử thực tế (2026-10-07, Ubuntu 24.04, Node 20, Chromium headless)

Các lần chạy dưới đây (trừ mục "Đã đăng nhập") ở chế độ **chưa đăng nhập**.

| Group | Kết quả | Exit |
| --- | --- | --- |
| `https://www.facebook.com/groups/mebimsuasaigon/` | Feed hiển thị, resolve được group ID `283717536207947`, lấy **1 bài** đủ 6 field, sau đó Facebook hiện dialog đăng nhập → dừng | 3 |
| `1247412039103364` | **4 bài** (3 bài nổi bật + 1 bài mới), author/content/URL 4/4, `posted_at` 1/4 → dialog đăng nhập → dừng | 3 |
| `133897270508143` | **4 bài**, tương tự (3 bài nổi bật không có thời gian) | 3 |
| `528788288371299`, `545079086212810` | "Nội dung này hiện không hiển thị" với người chưa đăng nhập → `GROUP_UNAVAILABLE` | 5 |

Quan sát về DOM (2026-10): mỗi phần tử con của `[role="feed"]` chứa bài viết trong một `[role="article"]`
riêng; link thời gian có `href` thật dạng `/groups/{slug}/posts/{id}/?__cft__...`; khối nội dung có
`[data-ad-preview="message"]`/`data-ad-rendering-role`; tác giả nằm trong `h2/h3`. Dialog đăng nhập là
`[role="dialog"]` chứa `input[name="pass"]` và xuất hiện ngay khi tải trang với người chưa đăng nhập.

Kiểm thử lỗi (chạy thật, không mock):

| Tình huống | Kết quả |
| --- | --- |
| Group ID sai định dạng / flag ngoài giới hạn | `INVALID_INPUT`, exit 2 |
| File session hỏng | `LOGIN_REQUIRED`, exit 3 |
| Session có cookie `c_user` đã hết hạn | `LOGIN_REQUIRED`, exit 3 |
| Headed mode khi không có display | `INVALID_INPUT` kèm gợi ý `HEADLESS=true`, exit 2 |
| Proxy chết (mất mạng) | retry 3 lần có backoff → `NAVIGATION_FAILED` |
| Proxy nhận kết nối nhưng không trả lời | timeout 5 s mỗi lần, retry → `NAVIGATION_FAILED` |
| `npm run login` không đăng nhập trong thời hạn | `LOGIN_REQUIRED`, exit 3, không ghi file session |
| Dedupe | cùng một bài xuất hiện 3–9 lần trong JSON + 1 lần trong DOM → output không trùng `post_id` |
| `.gitignore` | `storage/`, `.env`, `output/` bị ignore; `.env.example` vẫn được track |

**Đã đăng nhập** (người dùng tự chạy `npm run login`, 2026-10-07): group `684937728619320` → **50 bài**
(đạt `MAX_POSTS`), 50 `post_id` không trùng, cả 6 field có giá trị 50/50, thời gian đăng 16:13–16:40
cùng ngày (sắp xếp mới nhất hoạt động). Như vậy vòng scroll và việc tải thêm bài qua GraphQL hoạt động
trên Facebook thật. Một số `author_name` dạng `SunnyGiraffe8654` là tên ẩn danh do Facebook tạo cho
người đăng ẩn danh, không phải tên thật.

**Chưa kiểm thử được:** phát hiện session hết hạn qua redirect thật, checkpoint/CAPTCHA thật, và timeout
cứng (`CRAWL_TIMEOUT_MS` + 30 s) end-to-end.

### Bổ sung 2026-10-07: link ảnh (`image_urls`)

Theo yêu cầu Phase 2, crawler xuất thêm `image_urls`. Ảnh chỉ lấy từ nguồn JSON: khảo sát thực tế cho thấy
thẻ `<img>` của bài chưa được render trong DOM lúc snapshot. Chạy thật 10 bài: 10/10 có ảnh, 32 ảnh; link
tải được không cần cookie (HTTP 200). Link CDN có chữ ký và hết hạn sau một thời gian.

## 8. Mở rộng sau (không làm trong Phase 1)

Lưu DB, lập lịch, crawl lịch sử, xử lý comment, ảnh, API — để Phase 2 theo yêu cầu riêng.
