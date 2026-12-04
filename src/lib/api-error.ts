export type ApiError = { error?: string; fields?: string[] };

/** Reads an API error body, falling back to an empty result when the response is not a JSON object. */
export async function readApiError(response: Response): Promise<ApiError> {
  try {
    const value: unknown = await response.json();
    return value !== null && typeof value === "object" ? (value as ApiError) : {};
  } catch {
    return {};
  }
}
