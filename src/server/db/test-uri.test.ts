import { describe, expect, it } from "vitest";
import { mongoTestUri, validateMongoTestUri } from "./test-uri";

const validUri =
  "mongodb://user:pass@localhost:27017/reodite_test?authSource=reodite_test&directConnection=true&replicaSet=rs0";

describe("MongoDB integration URI", () => {
  it("returns only a validated local test URI", () => {
    expect(mongoTestUri(validUri, true)).toBe(validUri);
    expect(() => mongoTestUri("mongodb://user:pass@db.example/reodite_test", true)).toThrow(
      "localhost and the reodite_test database",
    );
  });

  it("allows missing configuration only when integration tests are optional", () => {
    expect(mongoTestUri(undefined, false)).toBeNull();
    expect(() => mongoTestUri(undefined, true)).toThrow("MONGODB_TEST_URI is required");
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])('accepts loopback host "%s"', (host) => {
    const uri = `mongodb://user:pass@${host}:27017/reodite_test?authSource=reodite_test&directConnection=true&replicaSet=rs0`;
    expect(() => validateMongoTestUri(uri)).not.toThrow();
  });

  it.each([
    "mongodb://user:pass@localhost:27017/reodite?authSource=reodite&replicaSet=rs0&directConnection=true",
    "mongodb://user:pass@localhost:27017/reodite_test%2F..%2Freodite?authSource=reodite_test&replicaSet=rs0&directConnection=true",
    "mongodb://user:pass@remote.example/reodite_test?authSource=reodite_test&replicaSet=rs0&directConnection=true",
    "mongodb://user:pass@localhost/reodite_test?authSource=reodite_test&replicaSet=rs0",
    "mongodb://user:pass@localhost/reodite_test?authSource=reodite_test&replicaSet=rs0&directConnection=true&readPreference=primary",
    "mongodb://user:pass@localhost/reodite_test?authSource=reodite_test&authSource=admin&replicaSet=rs0&directConnection=true",
    "mongodb://user:pass@localhost/reodite_test?authSource=reodite_test&replicaSet=rs0&directConnection=true#other-db",
    "mongodb+srv://user:pass@localhost/reodite_test",
    "not-a-uri",
  ])("rejects unsafe URI %s", (uri) => {
    expect(() => validateMongoTestUri(uri)).toThrow("localhost and the reodite_test database");
  });
});
