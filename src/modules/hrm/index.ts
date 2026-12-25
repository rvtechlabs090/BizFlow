/** Public API of the hrm module (populated by Phase 2A tasks). */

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
