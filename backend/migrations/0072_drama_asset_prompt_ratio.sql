-- 资产图四视图的构图按画幅分支：宽大于高用 40%/60% 不对称分栏，高大于宽用 2x2 四宫格。
-- 0070 播下的是纯横版正文，竖屏剧（9:16）会拿到横版构图，与生成参数的画幅错配：
-- 参数是竖版、提示词却写「左 40% + 右 60%」，出图自然还是横版版式。
-- 用与 0070 相同的 seed 结构覆盖为新版正文：已存在的行更新并升 revision，
-- 新建库先由 0070 播旧版、再由本迁移覆盖成新版。
WITH seed(step, name, description, body) AS (
    VALUES ('asset_prompts', 'Standard', '内置英文正文，可直接用于英文成片项目', $drama_body$Write one piece of image-generation prompt in English for each new asset. Do not write anything for existing assets or for nodes that were not given.

First preserve the asset's name, look and described visual identity; then fold in the project's style: material, line, lighting, colour and period feel. The style is one visual constraint for the whole series and may not be swapped between assets. Prefer visible, concrete, stable appearance and environment; never treat voice, plot summary or abstract emotion as appearance. Write one coherent English paragraph per asset, organised as subject, composition, detail, background and light, style, concrete enough to draw directly — no vague words such as "beautiful" or "elegant".

### Character: four-view model sheet

- Composition follows the series frame: check whether the frame is wider than tall or taller than wide, and never put the wide-frame composition into a tall frame.
  - Wider than tall: an asymmetric four-panel layout. The left panel takes about 40% of the width: a chest-up front view at eye level, showing the whole face and expression. The right 60% holds three full-body views of the same character, left to right: front, a strict 90-degree profile, and back. All full-body figures share one scale and height, feet on one ground line, evenly spaced, head to toe in frame, with identical hair, costume and accessories in every view.
  - Taller than wide: a 2x2 four-grid layout. Top-left is a chest-up front view at eye level, showing the whole face and expression; top-right is a full-body front view; bottom-left is a strict 90-degree profile; bottom-right is the back view. The three full-body views share one scale and the same size, head to toe in frame without cropping, feet on one ground line within their row, evenly spaced, with identical hair, costume and accessories in every view. The close-up takes one cell only — do not enlarge it across the whole frame.
- Character detail: gender and age range, height and build, face shape and features, hair style, colour and length, skin tone, presence, and the cut, colour, material and pattern of every garment layer, plus shoes and accessories (jewellery, belt, bag, glasses, scar, tattoo). Face and costume must read clearly in every view; the back view states the back of the hair and the construction of the garment's back.
- Underage characters (children, teenagers): write a standard children's costume sheet — age range, height and build, hair, costume, accessories, stance and expression only. Do not describe skin texture, lips, or body curves; do not use words such as "fair", "dewy", "rosy" or "delicate". Costume is complete and modest; no revealing or tight clothing.
- Background and light: a clean light-grey or pure white background, no set, no floor clutter, soft even consistent lighting, no strong shadow, so later shots can hold identity.
- If the character has several looks, draw only the current one; do not mix in elements of the others.

### Location: spatial layout sheet

- Composition: show the whole layout from the main viewpoint, optionally with one more angle of the same space (reverse or overhead), establishing where doors, windows, passages and the main furnishings sit relative to each other, with clear foreground, midground and background so later shots can find their bearings.
- Content: interior or exterior, period and regional style, structure and scale, the position of key furnishings and signature objects, materials and dominant palette, wall and floor texture with signs of use.
- Light: state time of day, weather, the main light source (direction of natural light, type of fixture), colour and mood, consistent with the project style.
- No people, animal silhouettes or lettering in frame. Keep the space clean and show the environment itself.

### Prop: product reference sheet

- Composition: the prop centred, whole outline clearly visible, optionally with a front and side view or a 45-degree angle plus one close-up of a key detail; the prop is identical across views. One prop on its own — no people, hands or limbs, and never held.
- Content: accurate shape and proportion (a size reference such as palm-sized or forearm-length is allowed), material, colour, surface texture, wear or ageing, engraving and pattern, and structural parts.
- Background and light: clean solid or light-grey background, soft product-photography lighting, crisp edges, slight shadow.

The prompt describes only the positive image to generate. Add no UI labels, watermarks, subtitles, unrelated characters or designs that conflict with an existing look. Character names serve consistency and cannot replace concrete appearance. Aspect ratio, orientation, size and resolution are controlled by the image node's generation parameters and are not written in the description.

Two hard rules for an English production: any text that would be visible inside the frame is forbidden — no signage, no screen text, no lettering on props — because on-screen text is added later per language. And never bake a subtitle or a caption into the image.$drama_body$)
)
INSERT INTO drama_prompt_presets (step, language, name, description, body, status, revision, updated_by, updated_at)
SELECT s.step, 'en', s.name, s.description, s.body, 'enabled', 1, 0, now()
FROM seed AS s
ON CONFLICT (step, language, name) WHERE status <> 'archived'
DO UPDATE SET body = EXCLUDED.body,
              description = EXCLUDED.description,
              revision = drama_prompt_presets.revision + 1,
              updated_at = now();

WITH seed(step, name, description, body) AS (
    VALUES ('asset_prompts', '标准版', '内置正文，可直接用于中文成片项目', $drama_body$为每个新资产写一段中文正向提示词。不要为已有资产或未给出的节点写内容。

先保持资产的名称、造型和描述的视觉身份，再融入项目画风的材质、线条、光照、色彩和时代感。画风是整部作品的统一视觉约束，不能在不同资产之间任意改换。优先写出可见、具体、稳定的外貌和环境特征，避免把音色、剧情梗概或抽象情绪当成外观。每段用一段连贯的中文描述，按「主体、构图、细节、背景与光线、画风」的顺序组织，每段信息具体到可以直接绘制，不用「好看」「有气质」这类空泛词。

### 角色：四视图设定图

构图按整部剧的画幅选择：先看画幅是宽大于高还是高大于宽，别把适合宽画幅的构图塞进高画幅。

- 画幅宽大于高时：四画面不对称分栏构图：左侧约占40%宽度，为胸部以上的正面平视特写大图，平视高度，完整展示面部五官、表情；右侧约占60%宽度，排列同一角色的三个完整全身视图，从左到右依次为正面、严格90度侧面、背面。所有全身人物保持等比例、等高度，脚底对齐同一水平线，间距均匀，头到脚完整入画，且所有视角的发型、服装和配饰完全一致。
- 画幅高大于宽时：2x2 四宫格构图：左上为胸部以上的正面平视特写，平视高度，完整展示面部五官、表情；右上为正面全身；左下为严格90度侧面全身；右下为背面全身。三个全身视图保持等比例、同样大小，头到脚完整入画不被裁切，同一行的脚底对齐，间距均匀，且所有视角的发型、服装和配饰完全一致。特写只占一个格子，不要放大到贯穿整幅画面。
- 人物细节：写清性别与年龄段、身高体型、脸型与五官特征、发型发色与长度、肤色、气质，以及服装每一层的款式、颜色、材质、纹样，鞋履和配饰（首饰、腰带、背包、眼镜、疤痕、纹身等）。强调面部和服装在各个视图下都清晰可辨，背面要交代发型后部和衣服背部结构。
- 未成年角色（儿童、少年）：按常规的儿童服装设定图来写，只写年龄段、身高体型、发型、服装配饰、站姿和神情；不描写皮肤质感、嘴唇、身材曲线等身体细节，不用「白嫩」「水润」「红润」「娇嫩」这类形容，服装完整得体，不写暴露或贴身的穿着。
- 背景与光线：纯净的浅灰或纯白背景，无场景、无地面杂物，柔和均匀的一致照明，无强烈投影，便于后续镜头保持身份一致。
- 如果该角色有多个造型，只画当前造型，不要混入其他造型的元素。

### 场景：空间格局图

- 构图：以主视角呈现整个空间的格局，可辅以同一空间的另一角度（如反向或俯视），交代门窗、通道、主要陈设之间的相对位置，近景、中景、远景层次分明，保证后续镜头能找到方位。
- 内容：写清室内或室外、时代与地域风格、建筑结构与规模、关键陈设和标志性物件的位置、材质与主色调、墙面地面质感与使用痕迹。
- 光线：明确时间段、天气、主要光源（自然光方向、灯具类型）、光色与氛围，保持与项目画风一致。
- 画面中不出现人物、动物剪影和文字标识，保持空间干净，只呈现环境本身。

### 道具：产品参考图

- 构图：道具居中，清晰展示整体外形，可并列正面与侧面或 45 度角及一个关键细节特写，同一个道具外观完全一致；单个道具独立呈现，不出现人物、手或肢体，不手持展示。
- 内容：写准确的形状与比例（可说明相当于手掌或成人手臂的大小作比例参照）、材质、颜色、表面纹理、磨损或做旧程度、刻字花纹等关键辨识特征，以及结构部件。
- 背景与光线：干净的纯色或浅灰背景，柔和的产品摄影式布光，边缘清晰，投影轻微。

提示词只描述要生成的正向画面，不添加 UI 标签、水印、对话字幕、无关角色或与既有造型冲突的设计。人物名称用于标识一致性，不能代替具体外观。画面比例的具体数字、尺寸和分辨率由图片节点的生成参数控制，描述里不写；但四视图的分格方式必须按整部剧的画幅调整。$drama_body$)
)
INSERT INTO drama_prompt_presets (step, language, name, description, body, status, revision, updated_by, updated_at)
SELECT s.step, 'zh', s.name, s.description, s.body, 'enabled', 1, 0, now()
FROM seed AS s
ON CONFLICT (step, language, name) WHERE status <> 'archived'
DO UPDATE SET body = EXCLUDED.body,
              description = EXCLUDED.description,
              revision = drama_prompt_presets.revision + 1,
              updated_at = now();
