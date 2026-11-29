/**
 * Y domain for an all-zero series. recharts scales one to 0..4, which a percent
 * formatter turns into an axis topping out at 400%. Module-level so the prop
 * keeps its identity across renders.
 */
export const FLAT_DOMAIN: [number, number] = [0, 1];
