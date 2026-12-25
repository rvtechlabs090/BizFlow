import type { ActionResult } from "./actionResult";

/** Friendly, actionable text for stable core error codes (settings pages). Client-safe. */
const MESSAGES: Readonly<Record<string, string>> = {
  LAST_OWNER: "A business must keep at least one active Owner. Make someone else an Owner first.",
  PLAN_LIMIT: "Your plan's limit has been reached. Upgrade your plan or remove an existing item first.",
  ALREADY_MEMBER: "This person is already a member of your business.",
  USER_NOT_INVITABLE: "This account cannot be invited.",
  OWNER_ROLE_RESTRICTED: "Only an Owner can change or assign the Owner role.",
  SELF_ROLE_CHANGE: "You cannot change your own roles.",
  GRANT_EXCEEDS_OWN_PERMISSIONS: "You cannot grant permissions that you do not hold yourself.",
  ROLE_NAME_TAKEN: "A role with this name already exists.",
  ROLE_IMMUTABLE: "The Owner role cannot be changed.",
  BRANCH_NAME_TAKEN: "A branch with this name already exists.",
  DEPARTMENT_NAME_TAKEN: "A department with this name already exists.",
  DEPARTMENT_CYCLE: "A department cannot sit under itself or one of its own sub-departments.",
  DEPARTMENT_NOT_EMPTY: "This department still has employees or sub-departments. Move them elsewhere first.",
  DESIGNATION_TITLE_TAKEN: "A designation with this title already exists.",
  DESIGNATION_CYCLE: "A designation cannot report to itself or to one that reports to it.",
  DESIGNATION_IN_USE: "Employees or other designations still use this designation. Change them first.",
  MODULE_CORE_REQUIRED: "The core module is always on and cannot be disabled.",
  MODULE_NOT_IN_PLAN: "This module is not included in your plan.",
  MODULE_DEPENDENCY_DISABLED: "Enable the modules this one depends on first.",
  MODULE_REQUIRED_BY_OTHER: "Another enabled module depends on this one. Disable that module first.",
  CREATE_BUSINESS_RATE_LIMITED: "You have created too many businesses recently. Please try again tomorrow.",
  PERMISSION_DENIED: "You do not have permission to do that.",
  EMPLOYEE_NO_TAKEN: "This employee number is already in use.",
  EMPLOYEE_EMAIL_TAKEN: "Another employee already uses this email address.",
  NIC_TAKEN: "An employee with this NIC already exists.",
  EMPLOYEE_EXITED: "This employee has left, so the record can no longer be edited.",
  MANAGER_DEPTH: "That manager choice would make the reporting chain longer than 20 levels.",
  LAST_DAY_IN_FUTURE: "The last working day has not been reached yet. Complete the exit on or after that day.",
  SELF_LINK_CHANGE: "You cannot change the employee link on your own login. Ask another administrator.",
  EMPLOYEE_ALREADY_LINKED: "This employee is already linked to a login. Unlink it first.",
  LOGIN_ALREADY_LINKED: "That login is already linked to another employee. Unlink it there first.",
  MEMBERSHIP_ALREADY_LINKED: "That login is already linked to another employee. Unlink it there first.",
  MANAGER_CYCLE: "That manager choice would create a reporting loop or a chain that is too long.",
  LOGIN_NOT_ACTIVE: "That login is not active, so it cannot be linked.",
  HOLIDAY_EXISTS: "A holiday with this date and name already exists.",
  LEAVE_TYPE_CODE_TAKEN: "A leave type with this code already exists.",
  // Leave requests (Phase 2B Task 5)
  SELF_APPROVAL: "You cannot approve or reject your own leave request. Another approver must decide it.",
  LEAVE_NOT_PENDING: "This request has already been decided or cancelled. Refresh to see its current status.",
  LEAVE_INSUFFICIENT_BALANCE: "There is not enough leave balance for this request.",
  LEAVE_NO_WORKING_DAYS: "The selected dates are all weekly off days or holidays, so there is nothing to apply for.",
  LEAVE_OVERLAP: "These dates overlap another pending or approved leave request.",
  LEAVE_SPANS_YEARS: "A request cannot span two calendar years. Split it at 31 December.",
  LEAVE_TYPE_INACTIVE: "This leave type is no longer available.",
  LEAVE_HALF_DAY_NOT_ALLOWED: "This leave type cannot be taken as a half day.",
  LEAVE_DATE_RANGE: "Leave cannot start in the past or end more than 366 days ahead.",
  LEAVE_ALREADY_STARTED: "This approved leave has already started. Ask HR to cancel it.",
  NO_EMPLOYEE_RECORD: "Your login is not linked to an employee record. Ask HR.",
  LEAVE_ADJUSTMENT_RANGE: "The total adjustment for this balance must stay between -999.5 and 999.5 days.",
  REPORT_TOO_LARGE: "This report has too many rows to export. Narrow the date range or filters.",
  LEAVE_BALANCE_INCONSISTENT: "This leave balance does not match its requests. Ask HR to review it before trying again.",
  // Leave year (Phase 2B Task 6)
  LEAVE_YEAR_RANGE: "Only the current or the next calendar year can be opened.",
};

export function friendlyMessage(code: string | undefined): string | undefined {
  return code ? MESSAGES[code] : undefined;
}

/** Swaps a failure's generic message for the friendly one when its code is known. */
export function friendlyFailure<T>(r: ActionResult<T>): ActionResult<T> {
  if (r.ok) return r;
  const m = friendlyMessage(r.code);
  return m ? { ...r, message: m } : r;
}
