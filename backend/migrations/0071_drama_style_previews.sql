-- 把四十二条画风的预览图接回后台目录。
--
-- 0069 给这些新画风写了 /drama-styles/<key>.webp，但当时图还没做，0070 把地址清空了；
-- 现在图已经出好（web/public/drama-styles 下四十二张 640×400 webp），这里把地址补回去。
-- 只补「内置条目且地址为空」的那些：运营自己建的画风即使没图也不该被塞一个不存在的地址，
-- 已经手填过地址的更不动。
WITH seeded(key) AS (
    VALUES
    ('3d_guoman'),
    ('3d_xuanhuan'),
    ('3d_myth'),
    ('3d_pixar'),
    ('3d_chibi'),
    ('3d_pet'),
    ('3d_mecha'),
    ('2d_webtoon'),
    ('2d_manhua'),
    ('2d_ancient_sweet'),
    ('2d_shoujo'),
    ('2d_comic'),
    ('2d_painterly'),
    ('2d_dark_gothic'),
    ('art_gongbi'),
    ('art_papercut'),
    ('art_candy_symmetry'),
    ('art_surreal_dream'),
    ('art_storybook'),
    ('art_classical_oil'),
    ('art_pixel'),
    ('art_future_tech'),
    ('live_ceo'),
    ('live_flash_marriage'),
    ('live_heiress'),
    ('live_rebirth'),
    ('live_warlord'),
    ('live_doctor'),
    ('live_baby'),
    ('live_palace'),
    ('live_xianxia'),
    ('live_farm'),
    ('live_republic'),
    ('live_suspense_crime'),
    ('live_horror'),
    ('live_apocalypse'),
    ('live_campus'),
    ('live_workplace'),
    ('live_hk'),
    ('live_scifi'),
    ('live_food'),
    ('live_rural')
)
UPDATE drama_presets AS p
SET preview_url = '/drama-styles/' || p.key || '.webp'
FROM seeded
WHERE p.kind = 'style'
  AND p.key = seeded.key
  AND p.is_builtin
  AND p.preview_url = '';
