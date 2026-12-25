import { formatDays } from "./helpers";

export type BalanceCardData = {
  leaveTypeId: string;
  leaveTypeName: string;
  leaveTypeCode: string;
  paid: boolean;
  allowNegative: boolean;
  entitled: number;
  carried: number;
  adjusted: number;
  taken: number;
  pending: number;
  available: number;
};

/** One card per leave type: what is left, with the breakdown in a definition list. */
export function BalanceCards({ balances, year }: { balances: BalanceCardData[]; year: number }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={`Leave balances for ${year}`}>
      {balances.map((b) => (
        <li key={b.leaveTypeId} className="grid gap-2 rounded-xl border p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-medium">{b.leaveTypeName}</h3>
            <span className="text-xs text-muted-foreground">{b.leaveTypeCode}</span>
          </div>
          <p className="text-2xl font-semibold tracking-tight">
            {b.paid && !b.allowNegative ? formatDays(b.available) : "No limit"}
            {b.paid && !b.allowNegative && <span className="ml-1 text-sm font-normal text-muted-foreground">available</span>}
          </p>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <dt>Entitled</dt>
            <dd className="text-right">{b.entitled}</dd>
            {b.carried !== 0 && (
              <>
                <dt>Carried forward</dt>
                <dd className="text-right">{b.carried}</dd>
              </>
            )}
            {b.adjusted !== 0 && (
              <>
                <dt>Adjusted</dt>
                <dd className="text-right">{b.adjusted}</dd>
              </>
            )}
            <dt>Taken</dt>
            <dd className="text-right">{b.taken}</dd>
            <dt>Pending</dt>
            <dd className="text-right">{b.pending}</dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}
