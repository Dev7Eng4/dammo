---
name: jp-psy-manga
description: Đặt phụ đề kiểu manga (chữ dọc 縦書き, khung vuông cho lời kể, bong bóng cho thoại 「…」) vào video tiếng Nhật trong dammo và chọn vị trí cho từng cảnh. Claude nhìn ảnh thật của mỗi cảnh có vẽ sẵn phụ đề, rồi chọn góc khung (trên/dưới, trái/phải) để không che mặt, không che người đang nói, không che hành động hay đồ vật mà lời đang nhắc; bong bóng đặt về phía người nói. Ghi kế hoạch vào video (manga-caption-plan.json) để app dùng lần ghép tới. Nhận id / đường dẫn video (server/data/youtube-channels/<kênh>/videos/<videoId>), id kênh, hoặc không kèm gì để quét. Dùng khi người dùng nói "caption manga", "phụ đề manga", "chữ dọc", "bong bóng thoại", "khung lời kể", "phụ đề che mặt", "đặt lại vị trí phụ đề", "manga caption", hoặc gõ "manga <video>" / "manga <kênh>".
---

# Phụ đề manga và chọn vị trí theo cảnh

**Vì sao có skill này.** App vẽ được phụ đề kiểu manga (caption style `manga_vertical`): chữ dọc, đọc từ phải sang trái; lời kể nằm trong khung vuông trắng viền đen; câu thoại của nhân vật (đoạn bắt đầu bằng 「 tới 」) nằm trong bong bóng bầu dục không đuôi. Tự nó chỉ đặt cố định: lời kể góc trên bên phải, bong bóng góc trên bên trái. Khung cao gần hết màn hình, nên đặt sai là che mặt nhân vật, che người đang nói, hoặc che đúng bát canh mà lời đang tả. Skill này nhìn **ảnh thật** của từng cảnh và chọn góc cho hợp.

## Cách app dùng kế hoạch
- File `manga-caption-plan.json` trong thư mục video: `{ "scenes": [ { "scene": 9, "narration": "top-left", "bubble": "top-right", "why": "…" } ] }`.
- `scene` đánh số từ 1 như tab Scene & ảnh. Góc là `top-right`, `top-left`, `bottom-right`, `bottom-left`. Cảnh không có trong plan dùng góc mặc định (`narration` top-right, `bubble` top-left).
- Một caption thuộc cảnh hiện lâu nhất trong lúc caption đó hiện. Cả khung lời kể và bong bóng của một cảnh dùng chung một plan entry; chúng không hiện cùng lúc.
- Plan chỉ có tác dụng khi **kênh chọn caption style `manga_vertical`** (form kênh: "Manga chữ dọc…") và video ghép bằng luồng ảnh AI (có `ai-scene-prompts.json`). App đọc plan lúc ghép video, nên video đã Created phải ghép lại mới thấy.
- Kích thước khung tự tính theo câu: lời kể mỗi cột tối đa 9 chữ (60px), bong bóng mỗi cột tối đa 7 chữ (56px), câu dài nhất khoảng 27 chữ. Câu dài cho khung cao gần hết màn hình: với khung cao, **trái hay phải** quan trọng hơn trên hay dưới.

Chạy bằng Bash trong `server/`. Video là id hoặc đường dẫn; video id bắt đầu bằng `-` thì viết sau `--` (`npm run -s manga -- info -- -rRp0nFsDag`).

```bash
npm run -s manga -- scan [kênh|video]                         # video có cảnh: caption style, số cảnh, số câu thoại, đã có plan chưa
npm run -s manga -- info <video>                              # ghi scenes.txt vào data/manga-skill/<kênh>/<video>/
npm run -s manga -- preview <video> [cảnh…] [--default] [--plan <file>] [--out <dir>]   # bảng 6 ô: ảnh cảnh + phụ đề dài nhất ở góc đang chọn
npm run -s manga -- check <video> [plan.json]                 # kiểm plan
npm run -s manga -- apply <video> [plan.json]                 # sao lưu plan cũ (manga-backup/), ghi plan vào video
npm run -s manga -- clear <video>                             # bỏ plan, quay về góc mặc định
```

`preview` không có `--plan` thì dùng `data/manga-skill/<kênh>/<video>/plan.json` nếu có, không thì plan đang nằm trên video, không thì góc mặc định. `--default` luôn vẽ góc mặc định.

## Chọn việc

| Người dùng gõ | Làm gì |
|---|---|
| `manga` / `manga <kênh>` | `scan`, báo video nào có nhiều thoại (hợp kiểu này nhất), kênh nào chưa chọn `manga_vertical`; hỏi làm video nào |
| `manga <video>` | Làm trọn các bước dưới |
| "chỉ xem", "xem phụ đề che gì" | Bước 1–2, báo cảnh bị che, không ghi plan |
| "sửa cảnh N" | `preview <video> N`, sửa entry của cảnh đó trong plan, `check`, `apply` |
| "bỏ vị trí đã chọn" | `clear <video>` |

## Quy trình một video

### 1. Đọc
`info <video>` rồi đọc **hết** `scenes.txt`. Mỗi cảnh:
- `#n giờ · ▢💬 · N=… B=…`: cảnh có lời kể (▢) và/hoặc thoại (💬), góc hiện tại.
- `ảnh:` đầu prompt ảnh: ai có trong cảnh, đứng đâu, làm gì. Dùng để biết **ai nói** câu thoại.
- Từng caption của cảnh, đúng như app sẽ vẽ.

Xác định người nói của mỗi câu 💬 bằng câu kể ngay trước hoặc sau (`夕食の席で、妻の洋子さんが聞きました。` → câu thoại trước đó là của 洋子) và prompt ảnh. Không chắc thì coi như không biết người nói.

Báo trước cho người dùng nếu:
- kênh chưa dùng `manga_vertical` (plan vẫn ghi được nhưng chưa có tác dụng);
- còn cảnh `⚠ THIẾU ẢNH`;
- video gần như không có thoại (kênh giảng giải): vẫn làm được, nhưng chỉ có khung lời kể.

### 2. Nhìn ảnh với góc mặc định
`preview <video> --default --out <scratchpad>/manga-default` rồi mở **từng** bảng bằng Read. Mỗi ô có nhãn `#n N=… B=…` ở dưới. **Quyết định bằng ảnh thật, không bằng prompt:** vị trí mặt, bàn tay, đồ vật trong ảnh thường khác prompt.

Ghi lại cảnh nào khung đang che thứ quan trọng.

### 3. Chọn góc
Với mỗi cảnh có caption, hỏi: khung lời kể (và bong bóng, nếu có thoại) đặt ở góc nào thì **không che**, theo thứ tự quan trọng:
1. **Mặt nhân vật**, nhất là mắt và miệng; mặt mascot.
2. **Người đang nói** câu thoại.
3. **Hành động hay đồ vật mà lời đang nói tới** (bát 煮物 khi lời tả món ăn, tay nhổ cỏ khi lời kể đang nhổ cỏ, quả hồng khi nói về cây hồng).
4. Chữ, biển hiệu, lịch, giấy có trong ảnh.
5. Phần còn lại của người: tóc, vai, thân.

Nên đặt khung lên: tường, trời, trần, nền mờ, sàn trống, khoảng trống giữa hai người nếu đủ rộng.

**Bong bóng thoại** (không có đuôi, nên **vị trí là cách duy nhất cho biết ai nói**):
- Đặt **cùng phía với người nói**, sát đầu người đó nhưng không đè lên mặt. Người nói bên trái thì bong bóng bên trái, thường ở trên.
- Người nói ở giữa: chọn phía có nhiều chỗ trống hơn cạnh đầu họ.
- Người nói không có trong ảnh (giọng từ ngoài khung, gọi điện): đặt phía cách xa mặt các nhân vật khác nhất, để không ai bị nhầm là người nói.
- Hai người trong ảnh: bong bóng **không** được nằm sát người nghe hơn người nói.

**Khung lời kể:**
- Ưu tiên góc trên. Góc dưới hợp khi phần trên có mặt người và phần dưới là sàn, tường hay bàn trống.
- Cảnh có cả lời kể và thoại: đặt khung lời kể ở **phía không có người nói**, để bong bóng và khung không "giành" cùng một phía.

**Giữ nhịp:** các cảnh liên tiếp cùng bối cảnh và cùng bố cục thì giữ nguyên góc; đổi góc mỗi cảnh làm mắt người xem phải tìm chữ. Chỉ đổi khi khung sẽ che điều ở mục 1–3. Không đổi góc chỉ để "đa dạng".

Ví dụ:
- Bàn ăn, chồng trái, vợ phải, chồng đáp 「うん」: bong bóng `top-left` (phía chồng), lời kể `top-right` (tường phía trên đầu vợ, không che mặt).
- Cận mặt ông ở giữa-trái, bát canh dưới phải, lời kể tả vị canh: lời kể `top-right`, không dùng `bottom-right` (che bát).
- Ông bên trái chỉ tay lên cây hồng, ông bên phải ngước nhìn, người bên trái nói: bong bóng phía trái nhưng nếu đè lên mặt ông ấy thì dùng `bottom-left` khi phần dưới trái là đất trống; quả hồng ở trên phải nên lời kể tránh `top-right`.

### 4. Kế hoạch
Ghi `data/manga-skill/<kênh>/<video>/plan.json`:
```json
{ "scenes": [
  { "scene": 2, "narration": "top-right", "bubble": "top-left", "why": "chồng (trái) đáp うん: bong bóng phía chồng; lời kể lên tường trên đầu vợ" },
  { "scene": 9, "narration": "top-left", "bubble": "bottom-left", "why": "小林 (trái) nói: bong bóng dưới trái trên đất trống, không đè mặt; quả hồng ở trên phải" }
] }
```
- Ghi **mọi cảnh có thoại** (để ghi rõ người nói và lý do), và mọi cảnh có lời kể mà góc mặc định che thứ ở mục 1–3. Cảnh khác không cần ghi.
- `why` tiếng Việt, ngắn: ai nói, khung tránh cái gì. App không dùng, người dùng duyệt nhanh nhờ nó.

### 5. Kiểm bằng mắt, ghi
1. `preview <video> <các cảnh trong plan> --out <scratchpad>/manga-plan` và mở từng bảng. Cảnh nào vẫn che mặt, che người nói, hay bong bóng gần người nghe hơn thì sửa plan và xem lại cảnh đó.
2. `check <video>` tới khi **ĐẠT**. Sửa hết `LỖI`; đọc `NHẮC`.
3. ĐẠT thì `apply <video>` **ngay, không hỏi**: chỉ ghi file plan vào thư mục video, có sao lưu ở `manga-backup/`, chưa tốn gì và chưa đổi video.

### 6. Báo và ghép lại
- Báo: số cảnh đã đặt góc, bảng ngắn các cảnh thoại (cảnh, người nói, góc bong bóng), các cảnh đổi góc lời kể và vì sao, đường dẫn các bảng preview.
- Kênh chưa dùng `manga_vertical`: nói người dùng chọn "Manga chữ dọc (khung vuông lời kể + bong bóng thoại)" ở caption style của kênh. **Không tự đổi cài đặt kênh.**
- Video **Prepared**: xong, lần "Tạo video" tới app dùng plan.
- Video **Created**: file mp4 vẫn là bản cũ. Hỏi người dùng rồi mới ghép lại: `npm run reassemble-video -- --channel <kênh> --video <video>` (chạy nền).

## Ranh giới
- Không đổi caption style của kênh, không bấm "Chuẩn bị video" / "Tạo video", không đăng video, không xoá `manga-backup/`.
- Không sửa `transcript.srt` hay kịch bản để đổi câu nào là thoại: app nhận thoại theo dấu 「」 của transcript. Thấy câu bị nhận sai (trích dẫn trong lời kể lại vào bong bóng, hay ngược lại) thì báo người dùng.
- Chia cảnh lại (`jp-psy-scene-split` `apply`) làm số cảnh đổi: chạy lại skill này sau khi có ảnh mới, vì plan cũ đánh số theo cảnh cũ.
- Video ghép từ một ảnh (luồng SI) không đọc plan: chỉ có góc mặc định.
- `manga-cli.ts` nằm trong `server/src/scripts/`, không được main.ts import, nên sửa nó không làm server khởi động lại.
