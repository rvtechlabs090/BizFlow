/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "module-public-api-only",
      comment: "Nothing outside src/modules/X may import src/modules/X/* except its index.ts.",
      severity: "error",
      from: { path: "^src/modules/([^/]+)/", pathNot: "^src/modules/$1/" },
      to: { path: "^src/modules/([^/]+)/", pathNot: ["^src/modules/$1/", "^src/modules/[^/]+/index\\.ts$"] },
    },
    {
      name: "module-public-api-only-external",
      comment: "Code outside src/modules may import a module only through its index.ts.",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/modules/" },
      to: { path: "^src/modules/[^/]+/", pathNot: "^src/modules/[^/]+/index\\.ts$" },
    },
    {
      name: "core-imports-no-module",
      comment: "src/modules/core may not import any other module.",
      severity: "error",
      from: { path: "^src/modules/core/" },
      to: { path: "^src/modules/", pathNot: "^src/modules/core/" },
    },
    {
      name: "hrm-imports-only-core",
      comment: "src/modules/hrm may import only core (never attendance, payroll, crm, reports or platform).",
      severity: "error",
      from: { path: "^src/modules/hrm/" },
      to: { path: "^src/modules/(attendance|payroll|crm|reports|platform)/" },
    },
    {
      name: "tables-only-in-repo-and-db",
      comment: "Only **/repo/** and **/db/** may import Drizzle table schemas.",
      severity: "error",
      from: { path: "^src/", pathNot: ["/repo/", "/db/", "\\.test\\.tsx?$"] },
      to: { path: "(^|/)db/schema(/|\\.ts$)" },
    },
    {
      name: "tables-drizzle-orm-only-in-repo-and-db",
      comment: "Only **/repo/** and **/db/** may import drizzle-orm.",
      severity: "error",
      from: { path: "^src/", pathNot: ["/repo/", "/db/", "\\.test\\.tsx?$"] },
      to: { path: "node_modules/drizzle-orm" },
    },
    {
      name: "ui-no-repo",
      comment: "src/app and src/components may not import **/repo/**.",
      severity: "error",
      from: { path: "^src/(app|components)/" },
      to: { path: "/repo/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    exclude: { path: "\\.test\\.tsx?$" },
  },
};
