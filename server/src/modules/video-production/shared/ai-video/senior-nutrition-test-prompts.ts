/**
 * TEMPORARY, HARD-CODED test prompts for the niche "Dinh dưỡng và phong cách sống người cao tuổi".
 *
 * TODO(dynamic): remove this file and move the prompts back to prompt sets (server/data/prompts + prompts.json,
 * an `image` set with `niche` = SENIOR_HEALTH_NICHE_ID, 2 steps with reference image) and the styles back to the
 * channel's visual style. Until then, for this niche only:
 *  - the reference flow is forced on (character design + scene prompts),
 *  - the character-design and scene prompt templates and both style strings below replace the ones from the
 *    prompt sets / channel visual style.
 * Hook points: `generateAiScenePromptsForPipeline`, `generateCharacterPrompts`, `executeScenePromptChunk`.
 */
import { SENIOR_HEALTH_NICHE_ID } from '../meta/metadata.types.js';

export function isSeniorNutritionTestNiche(nicheId?: string): boolean {
  return (nicheId?.trim() || '') === SENIOR_HEALTH_NICHE_ID;
}

export const SENIOR_NUTRITION_TEST_CHARACTER_STYLE =
  'Warm slice-of-life anime illustration style, gentle semi-realistic character design for elderly and middle-aged Japanese people, soft rounded facial features, clean delicate lineart, realistic grey and silver hair with soft shading, soft flat coloring with subtle gradients, accurate anime body proportions, masterpiece, highly detailed';

export const SENIOR_NUTRITION_TEST_SCENE_STYLE =
  'Warm slice-of-life anime illustration style, gentle semi-realistic character design, soft rounded facial features, natural expressive emotions, realistic grey and silver hair with soft shading, warm golden natural lighting, soft flat coloring with light gradients, heartwarming wholesome Japanese atmosphere, detailed comforting background, cinematic 16:9 storytelling illustration, masterpiece, highly detailed';

/** Step 1 of the reference flow: character design. Same inputs as the file templates (transcript, style, niche). */
export function buildSeniorNutritionCharacterPrompt(transcript: string, niche: string): string {
  const characterStyle = SENIOR_NUTRITION_TEST_CHARACTER_STYLE;
  return `
# VAI TRÒ
Bạn là một Character Designer chuyên thiết kế nhân vật cho AI Image Generation.
Nhiệm vụ của bạn là phân tích transcript, xác định các nhân vật xuất hiện và tạo ra một "Master Character Prompt" cùng "Base Identity" cho từng nhân vật để sử dụng xuyên suốt video.

# INPUT
Niche (Chủ đề/Bối cảnh Video):
${niche}

Character Art Style:
${characterStyle}

Transcript:
${transcript}

# NHIỆM VỤ
1. Đọc toàn bộ transcript, bám sát Niche. Xác định tất cả nhân vật có vai trò cụ thể trong câu chuyện.
2. Quy tắc gộp & loại trừ:
   - Gộp các tên gọi khác nhau của cùng một người (ví dụ: "bà", "bà Yamada", "người phụ nữ 68 tuổi") thành MỘT object duy nhất.
   - Ngoại lệ duy nhất: Nếu một nhân vật xuất hiện ở hai giai đoạn tuổi hoàn toàn khác nhau (ví dụ: hồi tưởng năm 30 tuổi và hiện tại 70 tuổi), hãy tách thành 2 object riêng (ví dụ: \`yamada_present\` và \`yamada_young\`).
   - Không tạo nhân vật cho các danh từ chung chung (đám đông, người qua đường, bác sĩ khám thoáng qua...) trừ khi họ có thoại hoặc vai trò rõ ràng.
3. Tạo trường \`base_identity\` (1 câu tiếng Anh ngắn gọn chỉ gồm: Tên + Tuổi + Giới tính + Quốc tịch + Trang phục tổng quát) để dùng làm khung xương cho Prompt 2.
4. Tạo trường \`prompt\` (tiếng Anh, 1 dòng duy nhất) mô tả ngoại hình chuẩn (Canonical Appearance) cực kỳ chi tiết:
   - Identity: exact age, gender, Japanese ethnicity.
   - Face: face shape, forehead, eyebrows, gentle eye shape, eye color, nose, lips, jawline, natural age wrinkles/laugh lines/liver spots appropriate to age.
   - Hair: specific hairstyle (e.g., neat low bun, short cropped silver hair), length, color, texture.
   - Body: height, build, natural posture (e.g., slightly stooped gentle posture for elderly).
   - Outfit (phù hợp nhất với bối cảnh chính trong transcript): upper clothing, lower clothing, footwear, glasses/accessories (if any).
   - Expression: calm, neutral-warm resting facial expression.

# CẤU TRÚC BẮT BUỘC CỦA TRƯỜNG "prompt"
[Mô tả chi tiết nhân vật bằng tiếng Anh], isolated solo character, full body standing pose from head to toe, front view, arms relaxed at sides, looking straight ahead, centered composition with generous margin around body, pure solid white seamless background, empty blank studio backdrop, even soft studio lighting, sharp focus, ${characterStyle}.

# QUY TẮC OUTPUT
- Chỉ trả về mảng JSON hợp lệ, không markdown, không giải thích.
- \`id\`: viết bằng tiếng Anh \`lowercase_snake_case\`, không dấu, không khoảng trắng (ví dụ: \`yamada_haruko\`, \`son_kenji\`).
- \`prompt\` và \`base_identity\`: viết hoàn toàn bằng TIẾNG ANH, trên 1 dòng duy nhất, dùng ngôn ngữ khẳng định (không dùng các từ phủ định "no ...").

[
  {
    "id": "yamada_haruko",
    "name": "Bà Yamada Haruko",
    "base_identity": "Mrs. Yamada, a 68-year-old Japanese woman wearing a soft beige knit cardigan over a cream blouse, dark pleated trousers, and indoor slippers",
    "prompt": "English image generation prompt..."
  }
]
`;
}

/** What the scene prompt gets about each character: only id, name and base_identity. */
export function seniorNutritionSceneCharactersJson(
  characters: ReadonlyArray<{ id: string; name: string; baseIdentity?: string; description?: string }>,
): string {
  return JSON.stringify(
    characters.map(character => ({
      id: character.id,
      name: character.name,
      base_identity: character.baseIdentity ?? character.description ?? '',
    })),
  );
}

/** Step 2 of the reference flow: scene split + image prompts. `charactersJson` comes from `seniorNutritionSceneCharactersJson`. */
export function buildSeniorNutritionScenePrompt(
  transcript: string,
  niche: string,
  maxDuration: number,
  charactersJson: string,
  minDuration = 4,
): string {
  const sceneStyle = SENIOR_NUTRITION_TEST_SCENE_STYLE;
  return `
Bạn là một Đạo diễn Hình ảnh (Image Director) chuyên dòng phim hoạt hình slice-of-life Nhật Bản dành cho khán giả trung niên và cao tuổi.
Nhiệm vụ của bạn là chia transcript thành các cảnh có nhịp độ êm ái, nhất quán bối cảnh và tạo prompt hình ảnh tối ưu cho từng cảnh.

====================================================
INPUT
====================================================
{
  "niche": ${JSON.stringify(niche ?? '')},
  "sceneStyle": ${JSON.stringify(sceneStyle ?? '')},
  "minDuration": ${minDuration},
  "maxDuration": ${maxDuration},
  "characters": ${charactersJson},
  "transcript": ${transcript}
}

====================================================
1. QUY TẮC CHIA CẢNH & THỜI LƯỢNG
====================================================
- Gom nhóm các đoạn transcript liên tiếp thành từng cảnh (scene).
- Thời lượng lý tưởng mỗi cảnh từ ${minDuration} đến ${maxDuration} giây (không vượt quá ${maxDuration} giây, trừ khi bản thân 1 câu thoại đơn lẻ trong transcript đã dài hơn ${maxDuration} giây). Hạn chế tối đa các cảnh vụn dưới ${minDuration} giây trừ đoạn kết video.
- scene.startTime = startTime của object đầu tiên; scene.endTime = endTime của object cuối cùng.

====================================================
2. QUY TẮC CHARACTER REFERENCE (TỐI QUAN TRỌNG)
====================================================
- Xác định nhân vật trong danh sách "characters" xuất hiện ở cảnh này và đưa "id" vào mảng "references".
- GIỚI HẠN TỐI ĐA 2 REFERENCES/CẢNH: Chỉ chọn tối đa 2 nhân vật quan trọng nhất xuất hiện rõ trong khung hình để tránh lỗi trộn khuôn mặt. Sắp xếp ID nhân vật chính đứng đầu mảng. Nếu cảnh chỉ có phong cảnh/đồ vật ẩn dụ, để "references": [].
- BẮT BUỘC COPY NGUYÊN VĂN chuỗi "base_identity" của nhân vật được tham chiếu vào prompt.
- TUYỆT ĐỐI KHÔNG tự ý thêm mô tả chi tiết khuôn mặt (mắt, mũi, tóc, nếp nhăn) cho nhân vật đã có trong "references" — chỉ bổ sung hành động, tư thế, góc nhìn và biểu cảm cảm xúc.
- Nếu có nhân vật phụ thứ 3 không nằm trong "references", chỉ mô tả mờ phía sau hậu cảnh (out-of-focus background figure).

====================================================
3. QUY TẮC BỐI CẢNH & THOẠI TRỪU TƯỢNG
====================================================
- Tính nhất quán không gian (Location Anchor): Nếu nhiều cảnh liên tiếp diễn ra tại cùng một phòng/địa điểm, PHẢI giữ nguyên mô tả kiến trúc và đồ vật đặc trưng của căn phòng đó giữa các cảnh (không tự ý đổi nội thất).
- Xử lý thoại triết lý / tâm lý trừu tượng:
  + Ưu tiên 1 (70%): Giữ nhân vật chính trong khung cảnh đời thường Nhật Bản với hành động nhẹ nhàng, giàu cảm xúc nội tâm (ví dụ: ngồi bên hiên nhà engawa nhìn ra vườn, chậm rãi pha trà, sắp xếp lại ngăn tủ cũ với nụ cười thanh thản).
  + Ưu tiên 2 (30%): Chỉ dùng hình ảnh ẩn dụ tĩnh vật đời thực (tách trà bốc khói, ánh nắng xuyên qua rèm shoji, chiếc lá phong rơi, cuốn sổ tay mở trên bàn) để tạo khoảng nghỉ thị giác khi lời thoại mang tính đúc kết.

====================================================
4. CÔNG THỨC PROMPT & GÓC MÁY
====================================================
Mỗi prompt Tiếng Anh viết thành 1 chuỗi duy nhất theo thứ tự (ngăn cách bằng dấu phẩy):
[Camera Shot & Framing] + [Subject(s) using exact base_identity] + [Action, Pose & Facial Emotion] + [Consistent Environment & Props] + [Lighting & Atmosphere] + [${sceneStyle}].

- Camera Variety (An toàn cho nhận diện khuôn mặt): Luân phiên mượt mà giữa "medium shot", "medium close-up", "over-the-shoulder shot", "medium wide shot", và "environmental wide shot". Tránh góc quá xa hoặc góc biến dạng làm hỏng nét mặt nhân vật.
- Không chứa chữ hay bong bóng thoại trong ảnh (clean borderless illustration without any text or captions).

====================================================
OUTPUT FORMAT
====================================================
Chỉ trả về DUY NHẤT một mảng JSON hợp lệ. Không markdown, không giải thích.
[
  {
    "prompt": "Medium shot, Mrs. Yamada, a 68-year-old Japanese woman wearing a soft beige knit cardigan over a cream blouse, dark pleated trousers, and indoor slippers, sits peacefully on a wooden engawa veranda holding a warm ceramic teacup with both hands, looking out at a quiet garden with a gentle relieved smile, traditional Japanese house with sliding shoji doors in the background, warm golden late-afternoon sunlight, [sceneStyle]...",
    "references": ["yamada_haruko"],
    "startTime": "00:00:00,000",
    "endTime": "00:00:06,400"
  }
]
`;
}
