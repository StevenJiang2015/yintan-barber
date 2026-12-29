import { readdirSync } from "node:fs";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// 每个场景目录一条规则：场景之间互相隔离，共用能力下沉到 src/core
const sceneDirs = readdirSync(new URL("./src/scenes", import.meta.url), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);
const sceneIsolation = sceneDirs.map((name) => ({
  files: [`src/scenes/${name}/**/*.{ts,tsx}`],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            regex: `^@/scenes/(?!${name}/)[^/]+/`,
            message: `场景 ${name} 不能直接引用其他场景的内部实现；共用能力请下沉到 src/core。`,
          },
        ],
      },
    ],
  },
}));

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 分层边界：核心层（src/core）必须与业务场景、页面、UI 解耦，只能被它们依赖，不能反向依赖。
  {
    files: ["src/core/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/scenes", "@/scenes/**", "**/scenes/**"],
              message: "src/core 不能依赖业务场景（src/scenes）。把场景相关逻辑放进场景目录，或通过 Scene 接口/参数注入。",
            },
            {
              group: ["@/components", "@/components/**", "@/app", "@/app/**", "**/components/**", "**/app/**"],
              message: "src/core 不能依赖页面或 UI 组件（src/app、src/components）。",
            },
          ],
        },
      ],
    },
  },
  // 前端分层边界：通用 UI 组件（src/components）不得直接引用任意具体场景内部实现，只能经由 @/scenes/cards 或 @/scenes/ui 聚合出口解耦。
  {
    files: ["src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@/scenes/[^/]+/",
              message: "src/components 不能直接引用具体场景内部实现；请通过 SceneClientConfig、CardHandlers 或 @/scenes/ui 注册表解耦。",
            },
          ],
        },
      ],
    },
  },
  ...sceneIsolation,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
