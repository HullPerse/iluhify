/** UI likeness (0..100) → spatial weight passed to the genetic assignment. */
export function likenessToProximity(likeness: number): number {
  const distanceFromTarget = 1 - Math.max(0, Math.min(100, likeness)) / 100;

  return 21 * Math.pow(distanceFromTarget, 2.5);
}
