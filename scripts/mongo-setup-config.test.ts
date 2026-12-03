import { describe, expect, it } from "vitest";
import {
  mongoVolumeName,
  updateMongoEnv,
  validateMongoCredential,
  validateMongoCredentials,
  type MongoCredentials,
} from "./mongo-setup-config";

const credentials: MongoCredentials = {
  mongoUri: "",
  rootUsername: "root_admin",
  rootPassword: "root-secret_123456",
  appUsername: "reodite_app",
  appPassword: "app-secret_456789",
};

describe("Mongo setup configuration", () => {
  it("uses Compose's normalized project name for the Mongo volume", () => {
    expect(mongoVolumeName("Reodite Setup!")).toBe("reoditesetup_mongodata");
  });

  it("updates only Mongo credential keys and preserves unrelated environment values", () => {
    const output = updateMongoEnv("LLM_API_KEY=keep-me\nMONGO_ROOT_USERNAME=old\n", credentials);
    expect(output).toBe(
      "LLM_API_KEY=keep-me\nMONGO_ROOT_USERNAME=root_admin\nMONGODB_URI=\nMONGO_ROOT_PASSWORD=root-secret_123456\nMONGODB_APP_USERNAME=reodite_app\nMONGODB_APP_PASSWORD=app-secret_456789\n",
    );
  });

  it("clears an existing external URI without adding a duplicate", () => {
    const output = updateMongoEnv(`MONGODB_URI=mongodb+srv://old\n${"MONGO_ROOT_USERNAME=root\n"}`, credentials);
    expect(output.match(/^MONGODB_URI=/gm)).toHaveLength(1);
    expect(output).toContain("MONGODB_URI=\n");
  });

  it("rejects credentials that cannot safely appear in a Mongo URI", () => {
    expect(() => validateMongoCredential("Mongo app password", "has/slash")).toThrow(
      "Mongo app password must be 16-128 characters and use only letters, numbers, hyphens, and underscores",
    );
    expect(() => validateMongoCredential("Mongo app password", "short")).toThrow("16-128 characters");
  });

  it("requires separate root and app credentials", () => {
    expect(() => validateMongoCredentials({ ...credentials, appUsername: credentials.rootUsername })).toThrow(
      "Mongo root and app usernames must differ",
    );
    expect(() => validateMongoCredentials({ ...credentials, appPassword: credentials.rootPassword })).toThrow(
      "Mongo root and app passwords must differ",
    );
  });
});
