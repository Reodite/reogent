export class PulseAdminError extends Error {
  constructor(
    readonly code: "validation" | "not_found" | "conflict",
    message: string,
    readonly fields?: string[],
  ) {
    super(message);
    this.name = "PulseAdminError";
  }
}
