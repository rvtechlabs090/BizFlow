/** Public API of the hrm module. */
export {
  listDepartments,
  listDepartmentHeadOptions,
  createDepartment,
  updateDepartment,
  deleteDepartment,
  type Department,
} from "./service/departments";
export {
  listDesignations,
  createDesignation,
  updateDesignation,
  deleteDesignation,
  type Designation,
} from "./service/designations";

// --- Employees (Phase 2A Task 5) ---
export {
  listEmployees,
  getEmployee,
  createEmployee,
  updateEmployee,
  addEmergencyContact,
  removeEmergencyContact,
  listEmploymentHistory,
  type EmployeeSummary,
  type EmployeeDetail,
  type EmergencyContact,
  type HistoryEntry,
} from "./service/employees";
export { nextEmployeeNumber } from "./repo/employeeRepo";
// --- end Employees ---

// --- Context enricher (Phase 2A Task 6) ---
export { hrmContextEnricher } from "./service/contextEnricher";
// --- end Context enricher ---
// --- CSV import (Phase 2A Task 11) ---
export { previewEmployeeImport, commitEmployeeImport, getEmployeeImportTemplate, type ImportPreview } from "./service/import";
export { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from "./validation/importSchema";
// --- end CSV import ---
// --- Photos and documents (Phase 2A Task 8) ---
export {
  setEmployeePhoto,
  removeEmployeePhoto,
  openEmployeePhoto,
  uploadDocument,
  listDocuments,
  openDocument,
  deleteDocument,
  type EmployeeDocument,
} from "./service/documents";
// --- end Photos and documents ---
// --- Lifecycle (Phase 2A Task 9) ---
export {
  startLifecycleCase,
  toggleChecklistItem,
  completeLifecycleCase,
  cancelLifecycleCase,
  confirmProbation,
  listLifecycleCases,
  type LifecycleCase,
} from "./service/lifecycle";
export { CHECKLIST_TEMPLATES, type ChecklistItem, type CaseType } from "./validation/lifecycleSchemas";
// --- end Lifecycle ---
// --- Login access (Phase 2A Task 10) ---
export {
  linkEmployeeLogin,
  unlinkEmployeeLogin,
  inviteEmployeeLogin,
  getEmployeeLoginState,
  type EmployeeLoginState,
} from "./service/loginLink";
// --- end Login access ---

// --- Holidays (Phase 2B Task 4) ---
export {
  listHolidays,
  createHoliday,
  updateHoliday,
  deleteHoliday,
  seedHolidayTemplate,
  currentHolidayYear,
  type Holiday,
} from "./service/holidays";
export { countWorkingDays, isWorkingDay, workingDaysFor } from "./service/workingDays";
export { FIXED_HOLIDAY_TEMPLATE } from "./validation/holidaySchemas";
// --- end Holidays ---
// --- Leave types (Phase 2B Task 3) ---
export {
  listLeaveTypes,
  createLeaveType,
  updateLeaveType,
  deactivateLeaveType,
  activateLeaveType,
  listPolicies,
  upsertPolicy,
  deletePolicy,
  getHrmSettings,
  updateHrmSettings,
  seedLeaveTemplate,
  resolveEntitlement,
  LEAVE_TEMPLATE,
  type LeaveType,
  type LeavePolicy,
} from "./service/leaveTypes";
// --- end Leave types ---
// --- Leave requests (Phase 2B Task 5) ---
export {
  applyLeave,
  decideLeave,
  cancelLeave,
  listLeaveRequests,
  listPendingApprovals,
  getLeaveRequest,
  LEAVE_HORIZON_DAYS,
  PENDING_APPROVALS_CAP,
  type LeaveRequest,
  type LeaveRequestDetail,
} from "./service/leave";
export {
  getMyBalances,
  getEmployeeBalances,
  adjustBalance,
  ensureBalance,
  proratedEntitlement,
  type LeaveBalance,
} from "./service/leaveBalances";
// --- end Leave requests ---
// --- Leave calendar (Phase 2B Task 7) ---
export {
  listLeaveCalendar,
  previewLeaveDays,
  listMonthNonWorkingDays,
  currentLeaveMonth,
  currentLeaveDate,
  monthEnd,
  LEAVE_CALENDAR_CAP,
  type LeaveCalendarEntry,
  type LeaveDaysPreview,
  type MonthNonWorkingDays,
} from "./service/leaveCalendar";
// --- end Leave calendar ---


// --- Leave year and events (Phase 2B Task 6) ---
export { previewLeaveYear, openLeaveYear, type LeaveYearPreview, type LeaveYearResult } from "./service/leaveBalances";
export { registerHrmEventHandlers } from "./service/leaveHandlers";
// --- end Leave year and events ---
// --- Reports (Phase 2B Task 8) ---
export { getReport, REPORT_DEFS, REPORT_MAX_ROWS, type Report, type ReportColumn } from "./service/reports";
export { toCsv, sanitizeCsvCell, type CsvColumn } from "./service/csv";
export { REPORT_NAMES, isReportName, type ReportName } from "./validation/reportSchemas";
// --- end Reports ---
