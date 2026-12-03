const TEST_DATABASE = "reodite_test";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** Returns a MongoDB integration URI only when it targets the dedicated local test database. */
export function mongoTestUri(uri: string | undefined, required: boolean): string | null {
  if (!uri) {
    if (required) throw new Error("MONGODB_TEST_URI is required for MongoDB integration tests");
    return null;
  }
  validateMongoTestUri(uri);
  return uri;
}

/** Rejects integration URIs that could connect outside the local test database. */
export function validateMongoTestUri(uri: string): void {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw invalidTestUri();
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const query = [...parsed.searchParams.entries()].sort(([left], [right]) => left.localeCompare(right));
  const allowedQuery = [
    ["authSource", TEST_DATABASE],
    ["directConnection", "true"],
    ["replicaSet", "rs0"],
  ].sort(([left], [right]) => left.localeCompare(right));
  if (
    parsed.protocol !== "mongodb:" ||
    !LOCAL_HOSTS.has(hostname) ||
    parsed.pathname !== `/${TEST_DATABASE}` ||
    parsed.hash !== "" ||
    parsed.username === "" ||
    parsed.password === "" ||
    query.length !== allowedQuery.length ||
    query.some(([key, value], index) => key !== allowedQuery[index]?.[0] || value !== allowedQuery[index]?.[1])
  ) {
    throw invalidTestUri();
  }
}

function invalidTestUri(): Error {
  return new Error("MongoDB integration tests require localhost and the reodite_test database");
}
