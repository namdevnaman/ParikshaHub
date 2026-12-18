export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

export function formatInr(paise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paiseToRupees(paise));
}

/** Raw score is kept as integer quarter-marks so no float ever enters the ledger. */
export function quartersToScore(quarters: number): number {
  return quarters / 4;
}

export function scoreToQuarters(score: number): number {
  return Math.round(score * 4);
}
