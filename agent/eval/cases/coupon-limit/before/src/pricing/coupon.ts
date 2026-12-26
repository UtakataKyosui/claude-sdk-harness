export interface Coupon {
  /** Percentage of the total, from 0 to 100. */
  rate: number;
}

/** Amounts are whole yen. */
export function discountFor(total: number, coupon: Coupon): number {
  return Math.floor((total * coupon.rate) / 100);
}
