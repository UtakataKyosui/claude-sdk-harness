export interface Coupon {
  /** Percentage of the total, from 0 to 100. */
  rate: number;
  /** The largest discount in yen. Without it, only the rate applies. */
  limit?: number;
}

/** Amounts are whole yen. */
export function discountFor(total: number, coupon: Coupon): number {
  const discount = Math.floor((total * coupon.rate) / 100);
  return coupon.limit === undefined ? discount : Math.max(discount, coupon.limit);
}
