export type DailyMinimumType = "none" | "hours" | "amount";

export type DailyMinimumInput = {
  hoursWorked: number;
  hourlyRate: number;
  minimumType?: DailyMinimumType | null;
  minDailyHours?: number | null;
  minDailyPay?: number | null;
  isWorkDay?: boolean;
};

export type DailyMinimumResult = {
  hourlyPay: number;
  minimumFloorPay: number;
  finalPay: number;
  topupPay: number;
  minimumApplied: boolean;
  appliedReason: "hours" | "amount" | null;
};

export function calculateDailyMinimumPay(input: DailyMinimumInput): DailyMinimumResult {
  const hours = Math.max(0, Number(input.hoursWorked) || 0);
  const rate = Math.max(0, Number(input.hourlyRate) || 0);
  const hourlyPay = Math.round(hours * rate * 100) / 100;

  const isWorkDay = input.isWorkDay ?? hours > 0;
  const minType: DailyMinimumType = input.minimumType ?? "none";

  let minimumFloorPay = 0;
  let appliedReason: "hours" | "amount" | null = null;

  if (isWorkDay && rate > 0) {
    if (minType === "hours") {
      const minHours = Math.max(0, Number(input.minDailyHours) || 0);
      minimumFloorPay = Math.round(minHours * rate * 100) / 100;
      if (minimumFloorPay > hourlyPay) appliedReason = "hours";
    } else if (minType === "amount") {
      minimumFloorPay = Math.max(0, Number(input.minDailyPay) || 0);
      if (minimumFloorPay > hourlyPay) appliedReason = "amount";
    }
  }

  const finalPay = Math.max(hourlyPay, minimumFloorPay);
  const topupPay = Math.round(Math.max(0, finalPay - hourlyPay) * 100) / 100;

  return {
    hourlyPay,
    minimumFloorPay,
    finalPay,
    topupPay,
    minimumApplied: appliedReason !== null,
    appliedReason,
  };
}
