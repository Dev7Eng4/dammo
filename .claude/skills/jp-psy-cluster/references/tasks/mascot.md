# {K} mascot — 3 prompt tạo mascot

Mục tiêu: 3 prompt tiếng Anh, mỗi prompt tạo **một ảnh tham chiếu nhân vật** (reference sheet) trên Google Flow, theo đúng bố cục mascot đang dùng trong dammo:
- nền trắng trơn;
- 4 góc nhìn;
- 6 đầu biểu cảm;
- 5 tư thế.

Ảnh này được tải lên làm mascot kênh. Hệ thống đọc nó để viết hồ sơ mascot và vẽ thumbnail, nên nó phải là ảnh tham chiếu sạch, không phải một cảnh minh hoạ.

## Bước 0: Đọc dữ liệu thắng mới nhất
Đọc các công thức hình mà bộ não `images` đã học từ video đang nổ:

```bash
cd server && npm run -s brain -- call images read_memory '{"brainId":"images","kind":"pattern","days":60}'
```

Báo cáo gốc nằm ở `docs/brains/images/` (file mới nhất), kèm ảnh ghép bìa và khung hình theo cụm.

Pattern trong bộ não mới hơn mục "Luật thắng" bên dưới. Nếu hai bên khác nhau thì theo bộ não, và nói cho người dùng biết điều gì đã đổi. Nếu bộ não trống thì dùng luật bên dưới.

## Luật thắng của ngách
Nguồn: 41 video nóng K1–K11 được xem bìa và khung hình ngày 25/11/2026 (`docs/brains/images/2026-11-25-visual-mascot-theo-cum.md`).

Format mascot thắng nhất ngách là **mascot "đầu tròn trắng"**. Nó xuất hiện ở 16/41 video, trung vị khoảng 1.100 view/giờ, và ít nhất 9 kênh đối thủ đang dùng. Mascot mới phải **giữ những gì làm nó thắng** nhưng **không được giống nó**.

**Giữ (vì sao thắng):**
1. **Mặt cực giản, đọc được ở cỡ bìa nhỏ:** mắt chấm hoặc vạch cong, miệng nhỏ, không mũi hoặc mũi rất nhỏ, má hồng nhẹ. Biểu cảm phải rõ khi bìa chỉ rộng 160 px.
2. **Không có tuổi cụ thể, gần như không có giới:** người xem 50–70 tự soi mình vào được. Tuổi được gợi bằng **trang phục và phụ kiện** (cardigan len, yukata, khăn choàng, kính tròn), không bằng nếp nhăn.
3. **Thân tỉ lệ người lớn thon, khoảng 3,5–4 đầu** (vai host 4–5 đầu), tay có ngón đơn giản. Nhờ vậy mascot làm được việc đời thường trong cảnh: rót trà, ngủ trong futon, lái xe, ngồi hiên. Mascot chibi 2 đầu tay tròn không cầm nắm được và trông như đồ chơi trẻ con.
4. **Nét vẽ hợp cảnh màu nước:** viền mảnh nâu đậm, tô mềm, có chút sắc độ. Cảnh thắng là tranh màu nước phòng Nhật, ánh vàng chiều hoặc trăng đêm. Mascot tô phẳng kiểu vector trên nền trơn là dạng thua (v8mE1P-3ERs: 9 view/giờ).
5. **Đổi vai bằng quần áo (chỉ vai lead):** thiết kế gốc phải đơn giản để sau này vẽ thêm vợ hoặc chồng, cháu, bạn bằng cách đổi áo, tóc, phụ kiện mà vẫn nhận ra cùng một "loài" nhân vật. Vai host thì ngược lại: mascot không bao giờ có bản vợ, chồng hay con cháu, vì người trong truyện do app vẽ thành người.
6. **Biểu cảm đủ hai đầu:** dịu (nhắm mắt thư thái, mỉm cười) cho cảnh trong video, và **mạnh** (há miệng cười, đổ mồ hôi, ngạc nhiên tròn mắt) cho bìa. Bìa thắng có mascot chiếm 1/3–1/2 khung với biểu cảm phóng đại.
7. **Phải nằm ngủ được:** format 寝ながら聴く 1–2 giờ dùng một ảnh tĩnh mascot ngủ trong futon cả video mà vẫn 1.000–2.000 view/giờ. Ở các cụm gánh format này (K2, K10, K11), **một trong 5 tư thế phải là nằm ngủ nghiêng, mắt nhắm** (`lying asleep on the side, eyes closed, peaceful`; K11 thêm `on a futon, dignified`). K5, K6 cũng là vai lead và đã có tư thế ngủ trong file cụm: giữ được, không bắt buộc.
8. **Đúng là người 50–70 tuổi, không trẻ con hoá:** trang phục và đồ vật của người lớn tuổi Nhật (cardigan, áo len, gile len, khăn choàng, mũ vải, kính đọc sách, sổ tay, tách trà, bình giữ nhiệt, túi vải). Không hoodie, tai nghe, ba lô, giày thể thao sặc sỡ, điện thoại chơi game; không thân tròn 2 đầu, không mầm cây hay đốm sáng kiểu nhân vật thiếu nhi. Tính cách điềm đạm, lịch sự; người xem phải thấy mascot "ngang hàng" với mình, không phải đứa cháu hay đồ chơi.

**Tránh:**
- **Bất kỳ biến thể "quả cầu trắng má hồng"** (đầu trắng trơn, mắt chấm, má hồng): đã bão hoà, người xem tưởng là kênh khác.
- Các kiểu đã phổ biến khác: đầu tròn màu cam, người que trắng, người 3D đen không mặt (đã có kênh K8 dùng), nhân vật có bản quyền.
- Tô phẳng vector không sắc độ.
- Đường viền đen dày kiểu sticker trẻ em.
- Trông như thiếu niên hay nhân viên văn phòng trẻ (xem luật 8).
- Dấu hiệu tuổi chế giễu: lưng còng quá mức, gậy, răng giả.

**Cách tạo khác biệt mà vẫn giữ luật:** đổi **hình đầu và chất liệu**, giữ mặt giản. Ví dụ:
- đầu hình giọt nước, hạt gạo, viên đá cuội, bánh mochi dẹt, hoặc mặt trăng khuyết;
- da màu (xám đá, be giấy washi, xanh khói, lam chàm nhạt) thay vì trắng trơn;
- một **dấu hình nhận diện** trên đầu, nhìn thấy ngay ở cỡ nhỏ: một sợi tóc xoăn, vệt màu như vân gỗ, chiếc mũ len gắn liền.

Silhouette phải nhận ra được khi tô đen toàn bộ.

**Bằng chứng mới (02/12/2026): người có mặt thật thắng mascot không mặt ở cảnh truyện.** Kênh 心理雑学ラボ đổi từ nhân vật đầu trứng sang anime retro vẽ người Nhật 50–65 tuổi; view trung vị từ khoảng 250 lên khoảng 9.500, mọi video trên 10k đều thuộc giai đoạn vẽ người. Vì vậy app giờ **chia vai mascot theo cụm** (bảng "Hình chính và vai mascot theo cụm" trong `common.md`, gốc ở `server/src/modules/brains/psy-clusters.ts`). Thiết kế mascot phải hợp **vai** của nó.

## Vai mascot quyết định thiết kế

Bước đầu tiên: tra vai của cụm, rồi thiết kế theo đúng mục dưới.

### Vai `lead` (K2, K5, K6, K10, K11): mascot là nhân vật chính
Mascot đóng vai người xem trong gần như mọi cảnh. Theo đủ "Luật thắng" ở trên.
- Phải làm được việc đời thường một mình: rót trà, đi dạo, nằm ngủ, ngồi tàu.
- K2, K10, K11: một trong 5 tư thế phải là nằm ngủ nghiêng (format 寝ながら).
- K11: trang nghiêm, tỉ lệ người thật, không dễ thương. Vì mascot đóng vai người xem, ưu tiên một người già bình thường đã buông bỏ lo âu (nhìn nghiêng, từ phía sau, hay mặt hiền) hơn một vị sư: người xem không phải nhà sư.

### Vai `host` (K1, K3, K4, K8, K9): mascot dẫn chuyện bên cạnh dàn người anime
Cảnh truyện do app vẽ **người Nhật có mặt thật** (dàn nhân vật tham chiếu riêng mỗi video). Mascot chỉ xuất hiện khoảng 1 cảnh trong 4: mở video, đầu chương, giải thích nghiên cứu bằng một ẩn dụ đơn giản, kết video, và góc bìa. Thiết kế phải:
1. **Đứng cạnh người anime mà không lạc tông:** cùng kiểu nét anime ấm (viền mảnh nâu đậm, tô cel mềm), không chibi 2 đầu, không đồ chơi. Thân khoảng 4–5 đầu để đứng cạnh người cao 6–7 đầu mà vẫn hợp.
2. **Nhìn là biết "người dẫn", không lẫn với nhân vật truyện:** không phải người già bình thường (người xem sẽ tưởng là ông Sato trong truyện). Dùng hình thể không phải người hoặc nửa người (cú, mèo, hạt giống, ngọn đèn lồng có mặt, cuốn sổ biết nói…) kèm một món "nghề dẫn": kính, sổ tay, cây bút, cây chỉ nhỏ.
3. **Tư thế của người dẫn** (thay 5 tư thế mặc định): `polite bow to greet the viewer`, `presenting with one open palm`, `pointing up with one finger to explain`, `holding an open notebook and thinking`, `waving goodbye`. Món đồ đặc trưng nên là thứ người dẫn cầm khi nói (sổ tay, cây bút, cây chỉ nhỏ) để tư thế cầm sổ không thêm đạo cụ lạ.
4. **Biểu cảm của người dẫn**, không phải của người trong truyện (không hurt, lonely, regretful, forced smile): đủ dịu cho cảnh dẫn (mỉm cười chào, gật gù, suy nghĩ, chỉ ra điều quan trọng, an ủi) và **một** biểu cảm mạnh cho bìa (tròn mắt ngạc nhiên há miệng, hoặc giật mình đổ mồ hôi). File cụm host đã ghi sẵn bộ 6 biểu cảm này.
5. K4: dáng "trí thức" (kính, áo vest hoặc khăn), nổi trên nền navy / tím. K8: điềm tĩnh, che chở, màu ấm hiền; không bao giờ giống "người khó chịu", cũng không phải nạn nhân trong truyện. K3: gọn gàng, đáng tin (gợi sổ tiết kiệm, không gợi giàu sang). K1, K9: ấm áp, như người kể chuyện bên lò sưởi.
6. **Hợp người xem lớn tuổi:** hình thể gợi sự hiền, đáng tin, có tuổi (cú đeo kính, mèo già mặc gile len, đèn lồng giấy có mặt, ấm trà có mặt…); không là con thú non hay nhân vật thiếu nhi. Ở Nhật cú (ふくろう, đọc như 不苦労 "không khổ") là hình may mắn quen với người lớn tuổi.

`{BODY}` cho vai host: `a non-human or half-human presenter character about 4 to 5 heads tall in warm Japanese anime line art (thin dark-brown outlines, soft cel shading) so it can stand next to anime people, expressive simple face, hands that can hold a notebook and point`.

### Vai `rare` (K7): gần như không dùng mascot
Video K7 dẫn bằng người và đồ vật. Nói với người dùng là **kênh K7 có thể không cần mascot**. Nếu họ vẫn muốn (cho avatar, bìa), làm như vai host (`{BODY}`, tư thế và luật hợp người lớn tuổi của host) nhưng đơn giản hơn: chỉ cần cảnh chào ở đầu và cảnh kết rõ ràng.

## Thiết kế 3 nhân vật
Đọc phần "Mascot" trong file cụm, rồi thiết kế 3 nhân vật:
- **Theo đủ "Luật thắng" ở trên**, cộng "Dạng thắng" và "Phong cách vẽ" của file cụm.
- **Khác 3 thiết kế đã có** trong file cụm (người dùng cần mascot mới cho kênh mới). Chỉ dùng lại khi người dùng nói rõ muốn bản gốc.
- **Khác nhau rõ** về hình đầu, màu chính và vai (một nhân vật trung tính, một gợi nữ, một gợi nam, hoặc một cặp; cặp vợ chồng chỉ dùng ở vai lead), để mỗi kênh cùng cụm có mascot riêng.
- **Màu chính tương phản** với "Giao diện thumbnail của cụm" (nền ấm thì mascot màu lạnh và ngược lại). Ghi mã màu kèm tên màu. Màu da hoặc đầu và màu áo phải khác nhau để không thành một khối.
- **Đúng 1 món đồ đặc trưng** gắn với chủ đề cụm (ví dụ kính đẩy lên trán cho cụm não tuổi già). Món đồ phải cầm được trong cảnh đời thường.
- Người xem là người Nhật lớn tuổi: dấu hiệu tuổi tinh tế, không chế giễu tuổi già, đúng luật 8 (trang phục, đồ vật của người 50–70, không trẻ con hoá).
- "3 thiết kế đã có" trong file cụm là mẫu cũ, làm trước khi có luật tỉ lệ thân và chia vai: nhiều mẫu chỉ 2–2,5 đầu, và ở cụm host là người già bình thường. Không lấy tỉ lệ đó; ở cụm host không lấy dạng người thường.
- K11 (video lời dạy): nhân vật trang nghiêm, tỉ lệ người thật, không dễ thương (xem file k11).

**Tự chấm trước khi trả lời.** Mỗi thiết kế phải qua đủ 7 câu; câu nào "không" thì sửa:
1. Nhìn bóng đen có nhận ra không, và có khác quả cầu trắng má hồng không?
2. Mặt có đủ giản để biểu cảm đọc được ở 160 px không?
3. Vai lead: có rót trà, lái xe, nằm ngủ được với tỉ lệ thân này không? Vai host: đứng cạnh một người anime 65 tuổi có hợp nét không, và có ai nhầm nó là nhân vật trong truyện không?
4. Vai lead: có đổi áo để thành vợ hoặc chồng, cháu mà vẫn nhận ra không? Vai host / rare: có chắc người xem không tưởng nó là một người trong truyện không (không phải người già bình thường, không có bản vợ chồng, con cháu)?
5. Màu có nổi trên nền bìa của cụm không?
6. Nét vẽ có hợp với cảnh màu nước (lead) hoặc dàn người anime (host) của cụm không?
7. Người 60–70 tuổi nhìn có thấy đây là nhân vật "của mình" không: trang phục, đồ vật, dáng điệu của người lớn tuổi, không trẻ con hoá?

## Mẫu prompt (giữ nguyên thứ tự: loại ảnh trước, nhân vật sau)
Điền `{SUBJECT}`, `{EXPRESSIONS}`, `{POSES}`, `{CONCEPT}`, `{DESIGN}`, `{STYLE}`, `{BODY}`:
- `{SUBJECT}`: `ONE character`. Cặp đôi (chỉ vai lead) thì dùng `ONE elderly couple (husband and wife always together)`.
- `{EXPRESSIONS}` / `{POSES}` / `{STYLE}`: lấy từ phần Mascot của file cụm (file cụm host đã ghi sẵn phong cách anime, biểu cảm và tư thế người dẫn). Ở K2, K10, K11, đảm bảo trong 5 tư thế có `lying asleep on the side, eyes closed, peaceful`. Đảm bảo trong 6 biểu cảm có ít nhất một biểu cảm mạnh cho bìa (`big open-mouth laugh`, `wide-eyed surprise with a sweat drop`…).
- `{BODY}`:
  - Vai lead (mặc định): `a simple distinctive head on a slim adult body about 3.5 to 4 heads tall, simple hands with soft fingers that can hold a teacup, minimal facial features (small eyes, tiny mouth, faint blush) that read clearly at thumbnail size`.
  - Vai host (K1, K3, K4, K8, K9): câu `{BODY}` ở mục "Vai `host`" phía trên.
  - K11 (video lời dạy): `realistic adult proportions, dignified and respectful, never chibi or cartoonish`.
- Vai host: `{POSES}` là 5 tư thế người dẫn ở mục "Vai `host`", không lấy tư thế trong file cụm.

```
Character reference sheet (model sheet) of {SUBJECT} for a YouTube mascot, on a PURE WHITE background. This is NOT a scene and NOT an illustration of a story. Layout like a sticker sheet: top-left, 4 full-body turnaround views in a row (front, three-quarter, side, back), standing neutral; top-right, a 3x2 grid of 6 head-only expression close-ups: {EXPRESSIONS}; bottom row, 5 full-body poses: {POSES}. Character: {CONCEPT} {DESIGN} Style: {STYLE} Clean character-sheet look, {BODY}. Same proportions, colors and outfit in every drawing. Only a soft gray oval shadow under the feet. No floor, no room, no furniture, no trees, no sky, no scenery, no props except the signature item, no text, no labels, no numbers, no logo, no watermark, no other characters.
```

- `{CONCEPT}` là một câu: nhân vật là ai, tính cách.
- `{DESIGN}` mô tả cố định: hình đầu và màu da (kèm mã), mắt, dấu hình nhận diện, tóc hoặc mũ, trang phục (kèm mã màu), món đồ đặc trưng, tỉ lệ đầu thân.
- Không viết "white round head" hay "rosy cheeks on a white face": đó là kiểu đã bão hoà.

## Định dạng trả lời
Tiêu đề `{K} mascot — {tên cụm}`, rồi hai dòng:
- Format nhân vật nào đang thắng ở cụm này (lấy từ "Dạng thắng" trong file cụm hoặc từ bộ não `images`).
- **Vai mascot của cụm** (lead / host / rare) và điều đó nghĩa là gì trong video: app vẽ cảnh quanh mascot, hay vẽ người và mascot chỉ dẫn chuyện.

Sau đó, với mỗi nhân vật:

### {số}. {tên nhân vật tiếng Việt}
- Ý tưởng: 1–2 câu tiếng Việt: vì sao hợp cụm, khác mascot đầu tròn trắng ở đâu, màu nổi trên nền nào.
- Tự chấm: 7/7, hoặc ghi câu nào còn yếu.
- Prompt (trong code block để copy):
```
...
```

Cuối cùng, 2–3 dòng nhắc cách dùng:
- Dùng chế độ tạo ảnh trên Flow, tỉ lệ 16:9. Bỏ bản nào có cảnh nền.
- Nếu Flow hay ra cảnh thì đính kèm mascot cũ làm mẫu bố cục và thêm câu đầu `Use the same sheet layout as the reference image, but draw this new character:`.
- Nếu mã màu bị vẽ thành chữ thì xoá mã, giữ tên màu.
- Ở cụm hợp format 寝ながら, gợi ý tạo thêm một ảnh cảnh mascot ngủ trong phòng tatami đêm để làm video 1 giờ.
