---
name: jp-psy-transcript-check
description: Kiểm tra transcript SRT tiếng Nhật của video trong dammo xem có lỗi nghe của AI (lỗi nhận dạng giọng nói ASR) không. Tìm đúng loại lỗi mà bước "Cập nhật transcript (LLM)" của app sửa (chữ Hán/kana sai do nghe nhầm, từ đồng âm sai nghĩa, lỗi gõ) nhưng CHỈ XEM VÀ BÁO, không sửa, không ghi gì vào video. Báo từng lỗi kèm dòng, mốc giờ, chữ sai → chữ đúng, độ chắc chắn. Không cần ChatGPT/Gemini hay API key. Nhận id / đường dẫn video (server/data/youtube-channels/<kênh>/videos/<videoId> hoặc media-downloads/youtube/<id>), id kênh, file .srt/.vtt, hoặc không kèm gì để quét. Dùng khi người dùng nói "kiểm tra transcript", "check transcript", "transcript có lỗi nghe không", "phụ đề sai chữ không", "lỗi ASR", "AI nghe sai", "soát transcript", hoặc gõ "check transcript <video>" / "transcript <kênh>", kể cả khi không nói rõ tên skill.
---

# Kiểm tra lỗi nghe trong transcript tiếng Nhật

Skill **chỉ đọc và báo**. Nó không sửa transcript, không ghi file nào vào thư mục video. Mọi file làm việc nằm trong thư mục `--out` ở scratchpad của phiên.

Nó tìm đúng loại lỗi mà bước **Cập nhật transcript (LLM)** của app sửa (`server/src/modules/video-production/shared/assets/transcript-updater.ts`, prompt `server/data/prompts/ja/update_transcript/step-1.js`). Transcript cũng được đọc theo cùng định dạng: lô 80 dòng `[index] text`. Khác app ở chỗ app ghi đè bản sửa vào file, còn skill chỉ liệt kê lỗi để người dùng tự quyết định.

## Chọn việc

| Người dùng gõ | Làm gì |
|---|---|
| `check transcript <video>` / đưa id, thư mục hoặc file | Kiểm tra trọn video đó (các bước dưới) |
| `transcript <kênh>` | `scan <kênh>`, báo bảng, hỏi kiểm tra video nào |
| `check transcript` (không kèm gì) | `scan`, báo bảng, hỏi như trên |

`scan` chỉ liệt kê video của kênh `reup_audio` tiếng Nhật, vì transcript của các kênh đó tải từ phụ đề tự động của YouTube. Transcript của kênh tự sản xuất sinh ra từ kịch bản, nên không có lỗi nghe.

## Lệnh

Chạy bằng Bash trong `server/`. `<work>` là một thư mục trong scratchpad, mỗi video một thư mục.

```bash
cd server && node_modules/.bin/tsx ../.claude/skills/jp-psy-transcript-check/scripts/transcript-check.mts scan [<kênh>]
```
```bash
cd server && node_modules/.bin/tsx ../.claude/skills/jp-psy-transcript-check/scripts/transcript-check.mts prep <video> --out <work> [--max-min 30]
```
```bash
cd server && node_modules/.bin/tsx ../.claude/skills/jp-psy-transcript-check/scripts/transcript-check.mts report <video> --out <work>
```

- `prep`: chọn file theo thứ tự app đọc: `transcript-updated.srt`, `transcript.srt`, rồi đến bản tải thô `transcript.ja.srt` / `.vtt`. File `.vtt` được làm sạch bằng `cleanSrt` của app trên một bản sao. Lệnh ghi `batch-01.txt`… và `manifest.json` vào `<work>`, rồi in tiêu đề gốc của video. Mặc định kiểm tra cả video; thêm `--max-min 30` để kiểm tra giống phạm vi của app.
- `report`: đọc `<work>/findings.json` và đối chiếu từng mục với SRT thật. Mục bị bỏ nếu index không tồn tại, nếu chữ sai không nằm trên dòng đó (hoặc vắt sang dòng kế tiếp), hoặc nếu chữ đúng trùng chữ sai. Lệnh in bảng (dòng, mốc giờ, sai → đúng, độ chắc, lý do, câu gốc) và ghi ra `<work>/report.md`.

## Quy trình

1. **Prep.** Chạy `prep`. Đọc tiêu đề gốc để nắm chủ đề, vì phải biết video nói gì mới nhận ra từ bị nghe nhầm (bệnh, thuốc, địa danh, thuật ngữ, tên người).

2. **Đọc từng lô và ghi lỗi.** Đọc lần lượt `batch-NN.txt`, nhìn cả vài dòng cuối của lô trước vì câu hay bị cắt ngang giữa hai dòng. Ghi mọi lỗi vào **một** file `<work>/findings.json`:
   ```json
   [
     { "index": 22, "wrong": "奇跡", "right": "軌跡", "reason": "đồng âm: 母が歩んだ軌跡 (con đường mẹ đã đi), không phải phép màu", "confidence": "high" }
   ]
   ```
   - `wrong` chép **nguyên văn** đoạn sai trên dòng đó (ngắn nhất đủ để chỉ ra lỗi), `right` là chữ đúng. `reason` viết bằng tiếng Việt, ngắn.
   - `confidence`: `high` khi chắc chắn sai (ngữ cảnh chỉ cho phép một nghĩa); `medium` khi rất có thể sai; `low` khi nghi nhưng có thể đúng là người nói nói vậy.
   - **Chỉ báo** loại lỗi app sửa: chữ Hán/hiragana/katakana sai do ASR nghe theo âm, từ đồng âm sai nghĩa (機会/機械, 意外/以外, 保険/保健…), lỗi gõ hoặc rơi chữ (誤字・脱字), như `たさやかな` → `たささやかな`.
   - **Không báo** những thứ app cũng không đụng tới: văn nói, câu cụt hay sai ngữ pháp, từ đệm, ngập ngừng, lặp (えー、あの、まあ…); câu bị cắt giữa hai dòng hoặc dòng bắt đầu bằng `、` / `。`; dấu câu thiếu; cách viết khác nhưng vẫn đúng (kanji hay kana, 2人 hay 二人).
   - Không có lỗi thì ghi `[]`.

   Video dài (trên khoảng 8 lô) có thể chia lô cho subagent đọc song song. Mỗi subagent nhận đường dẫn lô, tiêu đề gốc và các luật trên, rồi trả về mảng findings; sau đó gộp tất cả vào một `findings.json`. Subagent cũng không được ghi vào thư mục video.

3. **Report.** Chạy `report`. Nếu có mục bị bỏ vì không khớp thì xem lại: chép sai chữ thì sửa `findings.json` rồi chạy lại; tự đoán sai thì bỏ mục đó.

4. **Báo người dùng.** Báo số lỗi trên số dòng đã kiểm tra và tách theo độ chắc. Gửi bảng lỗi, hoặc nếu dài quá 30 dòng thì chỉ gửi các lỗi `high` và `medium`, kèm đường dẫn đầy đủ tới `report.md`. Nhận xét chung một câu, ví dụ "transcript khá sạch" hay "lỗi tập trung ở tên riêng". Không tự sửa transcript. Người dùng muốn sửa thì nhắc họ dùng bước Cập nhật transcript trong app, hoặc sửa tay theo bảng.
