/**
 * Rolls back a reservation write whose regeneration would change the end,
 * and so the on-screen resume time, of the planned off-air interval airing now
 * (programming spec 0006). Thrown inside the write's immediate transaction
 * so nothing it wrote commits; routes answer it as a refusal.
 */
export class AiringOffAirConflictError extends Error {
  readonly offAirEndsAt: number;

  // Names the end the airing off-air interval must keep, for the refusal's
  // details.
  constructor(offAirEndsAt: number) {
    super(
      "A reservation write would change the planned off-air interval airing now",
    );
    this.name = "AiringOffAirConflictError";
    this.offAirEndsAt = offAirEndsAt;
  }
}
