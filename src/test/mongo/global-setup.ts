import { validateMongoTestUri } from "../../server/db/test-uri";
import { dockerAvailable, removeContainer } from "./docker";
import { startTestMongo } from "./replica-set";

export async function setup(): Promise<() => void> {
  if (process.env.MONGODB_TEST_URI) {
    validateMongoTestUri(process.env.MONGODB_TEST_URI);
    process.env.REQUIRE_MONGODB_TESTS = "true";
    return () => {};
  }

  if (!dockerAvailable()) {
    throw new Error("MongoDB integration tests need Docker or a dedicated MONGODB_TEST_URI");
  }

  const testMongo = await startTestMongo();
  process.env.MONGODB_TEST_URI = testMongo.uri;
  process.env.REQUIRE_MONGODB_TESTS = "true";
  return () => removeContainer(testMongo.name);
}
