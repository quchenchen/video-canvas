-- 新增画风「影院级CG动画」。
--
-- 单独一个文件而不是改 0054：已发布的迁移永远不改，要加条目就新增（backend/AGENTS.md「数据库迁移」）。
-- 与 0054 同一张表、同一套列，sort_order 接在已有 12 条画风后面（12）。
-- 与「超写实3A级CG」的分界：那条以写实为底、动漫只是五官比例；这条反过来——角色本身就是风格化的
-- 三维动漫造型，靠 UE5 级的体积光、粒子与景深把画面拉到电影质感。
INSERT INTO drama_presets (kind, key, name, prompt, preview_url, sort_order, enabled, is_builtin)
VALUES
    ('style', 'cinematic_cg_anime', '影院级CG动画', '以 Unreal Engine 5 级实时渲染的 3D CG 动画电影语言呈现：角色是动漫化的三维造型，五官与身形经过风格化概括，皮肤带真实血色与细腻毛孔，头发、织物与金属按 PBR 物理材质响应，反射与粗糙度准确，发丝根根分明，衣摆被微风吹动而结构正确。体积光穿透雾气与悬浮微粒，华丽的粒子流体特效只作氛围铺垫，景深自然柔和，多层布光让环境的天光、反射与色温明确地落在肤色和服装上，整体是宽银幕电影构图与 3A 游戏过场动画的质感。', '/drama-styles/cinematic_cg_anime.webp', 12, true, true)
ON CONFLICT (kind, key) DO NOTHING;
