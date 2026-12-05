# oc-quota

Chạy OpenCode free tier qua một pool proxy — mỗi phiên một IP egress.

[English](README.md) · **Tiếng Việt**

> **Đã sửa cho Codeman + OCP 1.1.0: lỗi tưởng là proxy hết quota.**
> Session có ID do bên gọi tự đặt (`--session ses_<tự đặt>`) được tạo phía
> client. Free tier của OpenCode trả `provider.free-limit` trước câu trả lời đầu
> tiên, trên mọi proxy — đổi IP không chữa được. Hãy để server OpenCode tạo ID:
>
> ```sh
> ocp tui --proxy host:port                  # OpenCode tự tạo session
> # hoặc khi controller cần biết ID trước:
> SID=$(opencode --standalone api POST /api/session -d '{}' | jq -r .data.id)
> ocp tui --proxy host:port --session "$SID"
> ```
>
> Codeman làm việc này tự động (OCP 1.1+). Bản này cũng bỏ `--model` khỏi TUI
> (OpenCode 2.4.x từ chối) và thêm giao diện JSON cho máy đọc.

Một lệnh, mọi thư mục:

```
ocp                 mở TUI qua pool
ocp "prompt"        chạy một prompt
ocp probe 10        kiểm tra 10 proxy
```

Kiểm tra nhanh: `npm test` (không cần cài dependency).

## Vì sao cần

OpenCode free tier khoá ở hai tầng:

1. Máy chủ chỉ trả lời client OpenCode thật. Request thô từ Node, curl hay trình duyệt đều bị từ chối, dù cùng IP và cùng header.
2. OCP coi hạn mức/rate limit free tier là theo proxy: `429` thật hoặc wall
   `You've used today's free messages` thật sẽ cho proxy đó nghỉ, proxy kế tiếp
   thử lại. Hạn mức reset mỗi ngày.

Vì vậy proxy phải được gắn vào **chính process OpenCode**, không phải vào một lớp fetch bên ngoài. Công cụ này chạy `opencode --standalone` với `HTTPS_PROXY`, nên mỗi proxy là một IP egress thật.

> `provider.free-limit` không phải wall đó. Nó nghĩa là session ID do bên gọi
> tạo, không phải server OpenCode. Xem ô đầu trang; đổi proxy không giúp gì.

## Yêu cầu

- Node.js 18 trở lên
- OpenCode đã cài (`opencode` có trong PATH, hoặc chỉ đường bằng `--opencode`)
- OpenCode có subcommand `api` v2 (`POST /api/session`) khi controller tự tạo
  session ID; `ocp tui` không có `--session` thì không cần
- Một danh sách proxy

## Cài

Từ thư mục này:

```sh
npm install -g .
```

Từ git:

```sh
npm install -g github:Duc-python/oc-quota
```

Kiểm tra:

```sh
ocp doctor
```

## Thiết lập

```sh
ocp init --proxy-file /duong/dan/proxies.txt
```

Lệnh này tạo:

- `~/.config/ocp/config.json` — cấu hình
- `~/.config/ocp/proxies.txt` — bản sao danh sách proxy
- `~/.config/ocp/state.json` — cooldown, tự sinh khi chạy

Sau đó:

```sh
ocp probe 10     # kiểm tra 10 proxy còn sống
ocp list         # xem trạng thái
ocp              # mở TUI
```

### Dùng với Codeman

Codeman có tích hợp OCP sẽ tạo session OpenCode phía server trước khi mở TUI,
nên bạn không truyền `--session`.

1. Cài OCP 1.1+ (`npm i -g oc-quota@latest`), rồi chạy
   `ocp init --proxy-file …`, `ocp probe 10`, `ocp doctor`.
2. Trong Codeman mở **App Settings → OpenCode via OCP**: bật OCP, đặt binary
   `ocp`, để trống config dir nếu dùng `~/.config/ocp`, bật auto-rotate và giữ
   resume prompt `continue`.
3. Tạo session OpenCode. Khi gặp wall quota hoặc transport thật, Codeman report
   proxy (`limited`/`dead`), chọn key kế, respawn đúng session ID đã tạo và gửi
   `continue`.

## Định dạng proxy

Mỗi dòng một proxy, hỗ trợ:

```
host:port
host:port:user:pass
user:pass@host:port
http://user:pass@host:port
socks5://user:pass@host:port
http://user:pass@[2001:db8::1]:8080
```

Dòng bắt đầu bằng `#` là ghi chú. Proxy trùng host:port được bỏ qua. File proxy
và state được ghi với quyền `0600` trên POSIX.

## Lệnh

| Lệnh | Việc |
|---|---|
| `ocp` | mở TUI qua proxy còn sống |
| `ocp "prompt"` | chạy một prompt, tự xoay khi 429 |
| `ocp list` | bảng proxy + cooldown (30 dòng đầu) |
| `ocp list --all` | in toàn bộ |
| `ocp scan [n\|all]` | quét TCP nhanh, không gọi model |
| `ocp probe [n\|all]` | kiểm tra live, mặc định 10 |
| `ocp warp on\|off\|status\|rotate` | điều khiển Cloudflare WARP |
| `ocp init` | tạo cấu hình, nhập proxy |
| `ocp doctor` | kiểm tra binary, pool, WARP |
| `ocp config` | in cấu hình đang dùng |
| `ocp version` | phiên bản |

Cờ hay dùng:

```
--model <id>          model, mặc định opencode/deepseek-v4.1-flash-free
--proxy-file <path>   dùng file proxy khác cho lần chạy này
--max-tries <n>       số proxy thử cho một prompt
--concurrency <n>     số probe song song
--timeout <giây>      timeout mỗi lần chạy prompt
--no-proxy            chạy trực tiếp (không cần file proxy)
--warp                bật WARP và thêm nó vào pool cho lần chạy (run/tui)
--                    kết thúc cờ; phần còn lại là prompt
```

## Cấu hình

`~/.config/ocp/config.json`, mọi trường đều có mặc định:

```json
{
  "model": "opencode/deepseek-v4.1-flash-free",
  "proxyFile": "C:\\Users\\me\\.config\\ocp\\proxies.txt",
  "stateFile": "C:\\Users\\me\\.config\\ocp\\state.json",
  "opencode": "auto",
  "maxTries": 6,
  "pickTries": 10,
  "concurrency": 6,
  "runTimeoutSec": 420,
  "probeTimeoutSec": 100,
  "limitCooldownMin": 360,
  "deadCooldownMin": 15,
  "warp": {
    "cli": "auto",
    "proxyUrl": "http://127.0.0.1:40000",
    "port": 40000
  }
}
```

Biến môi trường ghi đè file:

```
OCP_MODEL
OCP_PROXY_FILE
OCP_STATE
OCP_OPENCODE
OCP_CONFIG_DIR
OPENCODE_BIN
```

## Cách hoạt động

- `ocp` chọn proxy còn sống theo vòng trên **toàn bộ danh sách** (cursor không bị lệch khi pool co giãn), đặt `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` (cả biến chữ thường), chạy `opencode --standalone`. Cờ `--standalone` là bắt buộc: `opencode run` thường đẩy việc qua service nền, mà service nền không nhận biến môi trường của shell.
- `ocp probe` chạy mỗi proxy trong thư mục tạm riêng, config riêng, database riêng. Probe song song không tranh nhau.
- Kết quả được phân loại: `ok`, `limited` (hết hạn mức hoặc 429), `dead` (proxy hỏng, timeout, lỗi auth), `error`.
- Proxy `limited` nghỉ 6 tiếng, proxy `dead` nghỉ 15 phút. Cursor và cooldown lưu trong `state.json`; ghi atomic, quyền `0600`.
- Khi chạy prompt, gặp `limited`/`dead` thì tự nhảy proxy kế, tối đa `maxTries` lần.
- Trước mỗi lần chạy, proxy được kiểm TCP 2,5 giây. Proxy không mở cổng bị đánh `dead` và bỏ qua, không đưa vào OpenCode để nó retry 10 lần.
- Nếu cả pool đều `dead`, tool tự quét TCP song song rồi chọn lại — không cần chạy `ocp scan` bằng tay. **Proxy đang cooldown vì `limited` không bao giờ bị sweep đánh `ok`**, vì mở cổng không có nghĩa là còn quota.
- `ocp scan` cũng chỉ cập nhật proxy không bị `limited`; quét TCP không thể chứng minh còn hạn mức.
- OpenCode tự retry khi gặp lỗi mạng. Tool đếm số dòng `retrying (attempt N)` và cắt ở lần thứ hai, nên một proxy hỏng chỉ tốn vài giây.
- Trên Windows, shim `.cmd` của npm được resolve về `.exe` thật để prompt có dấu cách/`%` không bị `cmd.exe` bóp méo.

## WARP

WARP đi qua được cửa client, nhưng IP của nó dùng chung nên phần lớn đã cạn xô. Dùng như lớp dự phòng, không phải nguồn xoay.

```sh
ocp warp on       # proxy mode tại 127.0.0.1:40000, không đổi route hệ thống
ocp --warp "..."  # bật WARP, thêm vào pool rồi chạy prompt
ocp tui --warp    # bật WARP rồi mở TUI
ocp warp off      # ngắt, trả về mode tunnel
```

`ocp warp on` cố tình dùng proxy mode. Bật full tunnel giữa phiên sẽ đổi route toàn hệ thống và đứt kết nối đang mở.

## Khắc phục

**opencode binary not found** — cài OpenCode, hoặc `ocp init --opencode <path>`, hoặc đặt `OCP_OPENCODE`.

**no proxy ready** — tất cả đang cooldown. `ocp list` xem còn bao nhiêu `limited`/`dead`. Chờ hết cooldown, thêm proxy mới, hoặc `ocp probe all` để kiểm tra lại các proxy đã hết hạn cooldown.

**`provider.free-limit` trên mọi proxy** — đây là session ID, không phải proxy.
`--session ses_<tự đặt>` bị từ chối trước câu trả lời đầu tiên. Chạy `ocp tui`
không có `--session`, hoặc tạo ID bằng
`opencode --standalone api POST /api/session -d '{}'` rồi truyền `ses_…` nhận
được.

**Mọi proxy đều 429** — IP đã cạn hạn mức ngày. Các proxy đó được giữ cooldown 6 tiếng (không bị sweep reset), nên thêm proxy khác hoặc chờ qua mốc 00:00.

**Invalid credential / 401** — proxy hoặc credential hỏng; tool xếp `dead` và chỉ nghỉ 15 phút thay vì khoá 6 tiếng như hết quota.

**`Retry due · attempt 3 · ECONNREFUSED`** — proxy chết giữa phiên. Từ bản 1.0.2, tool kiểm TCP trước mỗi lần chạy, cắt sau 2 lần OpenCode retry, và tự quét lại toàn pool khi không còn proxy nào mở cổng. Sweep 802 host mất khoảng 20 giây.

**no reachable proxy** — không còn proxy nào mở cổng. `ocp scan` để quét, hoặc nạp danh sách mới. Tool dừng sau vài giây, không đợi OpenCode retry 10 lần.

**Proxy chậm** — proxy công khai thường 20-30 giây mỗi request. Dùng `ocp probe` để lọc, giữ lại những con nhanh.

## Ghi chú

- Hạn mức free tier reset mỗi ngày. OCP coi `429`/wall free-message thật là theo
  proxy và cho proxy đó nghỉ; `provider.free-limit` của session do bên gọi tạo
  không phải tín hiệu hạn mức.
- Không có cách nào đổi IP mỗi request. Mỗi proxy là một IP tại một thời điểm.
- Proxy thấy được host đích và metadata TLS. Chỉ dùng cho free tier; đừng đặt key trả tiền sau lớp proxy này.
- Mã nguồn không chứa proxy, key, hay đường dẫn máy cá nhân.

## Phát triển

```sh
npm run check   # node --check toàn bộ .mjs
npm test        # node:test, không cần dependency
```

CI (`.github/workflows/ci.yml`) chạy cả hai trên Node 18, 20 và 22.

Xem [CHANGELOG.md](CHANGELOG.md) cho các bản phát hành.

## Giấy phép

MIT. Xem `LICENSE`.
