// Seed data for global catalogs: modules, plans (PLACEHOLDER limits/prices) and their modules.

export const moduleSeeds = [
  { code: "core", name: "Core", dependsOn: [] },
  { code: "hrm", name: "HR Management", dependsOn: ["core"] },
  { code: "attendance", name: "Attendance", dependsOn: ["hrm"] },
  { code: "payroll", name: "Payroll", dependsOn: ["hrm"] },
  { code: "crm", name: "CRM", dependsOn: ["core"] },
  { code: "self_service", name: "Self Service", dependsOn: ["hrm"] },
  { code: "reports", name: "Reports", dependsOn: ["core"] },
] as const;

const allModuleCodes = moduleSeeds.map((m) => m.code);

/** null limit = unlimited. All numbers are placeholders until pricing is decided. */
export const planSeeds = [
  {
    code: "starter",
    name: "Starter",
    priceMonthly: "0",
    priceAnnual: "0",
    maxEmployees: 25,
    maxUsers: 5,
    maxBranches: 1,
    isActive: true,
    modules: ["core", "hrm", "attendance"],
  },
  {
    code: "business",
    name: "Business",
    priceMonthly: "0",
    priceAnnual: "0",
    maxEmployees: 100,
    maxUsers: 20,
    maxBranches: 5,
    isActive: true,
    modules: ["core", "hrm", "attendance", "payroll", "reports"],
  },
  {
    code: "professional",
    name: "Professional",
    priceMonthly: "0",
    priceAnnual: "0",
    maxEmployees: 500,
    maxUsers: 100,
    maxBranches: 20,
    isActive: false,
    modules: allModuleCodes,
  },
  {
    code: "enterprise",
    name: "Enterprise",
    priceMonthly: "0",
    priceAnnual: "0",
    maxEmployees: null,
    maxUsers: null,
    maxBranches: null,
    isActive: false,
    modules: allModuleCodes,
  },
] as const;
