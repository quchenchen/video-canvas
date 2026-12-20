import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const nginx = readFileSync(join(import.meta.dir, "../../../nginx.conf"), "utf8");

// 与静态目录同名的页面必须直接返回 SPA 入口，保留带文件名的子路径给静态资源。
for (const route of ["/assets", "/skills"]) {
  test(`Nginx 直接访问 ${route} 有无尾斜线都返回应用入口`, () => {
    for (const path of [route, route + "/"]) {
      const block = nginx.split(`location = ${path} {`)[1]?.split("}")[0];
      expect(block?.trim()).toBe("try_files /index.html =404;");
    }
  });
}
