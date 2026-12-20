import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";

import { getAgentSkills } from "@/api/agent/skill";
import instance from "@/utils/requests/request";
import {
  filterSkills,
  filterSkillsByGroup,
  skillGroupLabels,
  skillMenuNotice,
  type AgentSkillOption,
} from "@/utils/agent/skills";

const originalAdapter = instance.defaults.adapter;
let originalStorage: PropertyDescriptor | undefined;

/** bun 测试环境没有 DOM，请求拦截器读 token 要用到 localStorage，用内存实现顶替 */
beforeEach(() => {
  originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    } as Storage,
    configurable: true,
  });
});

afterEach(() => {
  instance.defaults.adapter = originalAdapter;
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

/** 让真实的请求实例直接返回给定的后端响应体，并记下发出的请求 */
function stubBackend(body: unknown) {
  const requests: InternalAxiosRequestConfig[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push(config);
    return { data: body, status: 200, statusText: "OK", headers: {}, config };
  };
  instance.defaults.adapter = adapter;
  return requests;
}

describe("@ 弹层的技能目录：接口契约", () => {
  test("读 GET /agent/skills，原样给出 name、title、description、source", async () => {
    const requests = stubBackend({
      code: 0,
      msg: "ok",
      data: [
        {
          name: "script-breakdown",
          title: "剧本拆镜",
          description: "按场次拆分",
          source: "builtin",
        },
        { name: "dialogue-polish", title: "对白润色", description: "改对白", source: "imported" },
      ],
    });
    const list = await getAgentSkills();
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("get");
    expect(requests[0].url).toBe("/agent/skills");
    expect(list).toEqual([
      { name: "script-breakdown", title: "剧本拆镜", description: "按场次拆分", source: "builtin" },
      { name: "dialogue-polish", title: "对白润色", description: "改对白", source: "imported" },
    ]);
  });

  test("后端返回 null（没有启用的技能）时给空数组", async () => {
    stubBackend({ code: 0, msg: "ok", data: null });
    expect(await getAgentSkills()).toEqual([]);
  });
});

describe("filterSkills", () => {
  const skills: AgentSkillOption[] = [
    {
      name: "script-breakdown",
      title: "剧本拆镜",
      description: "按场次和镜头拆分",
      source: "builtin",
    },
    {
      name: "keyframe-prompt",
      title: "关键帧提示词",
      description: "含景别、构图、光线",
      source: "builtin",
    },
    {
      name: "dialogue-polish",
      title: "对白润色",
      description: "改对白，注意光线",
      source: "imported",
    },
  ];

  test("按名称、技能名、说明搜索，忽略大小写；没有命中为空；空关键词返回全部", () => {
    expect(filterSkills(skills, "拆镜").map((s) => s.name)).toEqual(["script-breakdown"]);
    expect(filterSkills(skills, "KEYFRAME").map((s) => s.name)).toEqual(["keyframe-prompt"]);
    expect(filterSkills(skills, "光线").map((s) => s.name)).toEqual([
      "keyframe-prompt",
      "dialogue-polish",
    ]);
    expect(filterSkills(skills, "不存在的东西")).toEqual([]);
    expect(filterSkills(skills, "  ")).toHaveLength(3);
  });
});

describe("技能广场：标签搜索与分类", () => {
  const skills: AgentSkillOption[] = [
    {
      name: "director",
      title: "无限画布总导演",
      description: "搭建画布工作流",
      source: "builtin",
      tags: ["导演", "画布提效"],
    },
    {
      name: "ad",
      title: "15 秒广告",
      description: "竖屏带货成片",
      source: "builtin",
      tags: ["商业广告", "广告"],
    },
    {
      name: "custom",
      title: "团队流程",
      description: "内部任务",
      source: "imported",
    },
  ];

  test("输入已确认的内置短命令也能找到技能，导入同名项不冒用别名", () => {
    const skill = { ...skills[0], name: "character-casting-turnaround", title: "角色定妆" };
    expect(filterSkills([skill, { ...skill, source: "imported" }], "/casting")).toEqual([skill]);
    expect(filterSkills([skill], "casting 角色")).toEqual([skill]);
    expect(filterSkills([skill], "/casting/notes")).toEqual([]);
  });
  test("搜索也匹配标签", () => {
    expect(filterSkills(skills, "画布提效").map((s) => s.name)).toEqual(["director"]);
    expect(filterSkills(skills, "商业广告").map((s) => s.name)).toEqual(["ad"]);
  });

  test("按分类筛选：广告、画布提效、未命中的分组", () => {
    expect(filterSkillsByGroup(skills, "workflow").map((s) => s.name)).toEqual(["director"]);
    expect(filterSkillsByGroup(skills, "commercial").map((s) => s.name)).toEqual(["ad"]);
    expect(filterSkillsByGroup(skills, "short-drama")).toEqual([]);
    expect(filterSkillsByGroup(skills, "all")).toHaveLength(3);
  });

  test("卡片上的分类标签只显示命中的分组，无标签导入技能为空", () => {
    expect(skillGroupLabels(skills[0])).toEqual(["画布提效"]);
    expect(skillGroupLabels(skills[1])).toEqual(["广告"]);
    expect(skillGroupLabels(skills[2])).toEqual([]);
  });
});

describe("skillMenuNotice：输入 / 弹出的技能菜单没有可选项时给什么提示", () => {
  test("加载中、加载失败各有提示", () => {
    expect(skillMenuNotice("loading", 0, 0)).toBe("正在加载技能…");
    expect(skillMenuNotice("error", 0, 0)).toBe("技能加载失败，请用下方的技能按钮重试");
  });

  test("目录为空和关键词没命中要分开说", () => {
    expect(skillMenuNotice("ready", 0, 0)).toBe("还没有启用的技能");
    expect(skillMenuNotice("ready", 3, 0)).toBe("没有找到匹配的技能");
  });

  test("有可选项时不给提示", () => {
    expect(skillMenuNotice("ready", 3, 2)).toBeNull();
  });
});
