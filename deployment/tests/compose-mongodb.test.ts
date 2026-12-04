import { describe, expect, it } from "vitest";
import { composeAvailable, withComposeEnvironment } from "./compose-fixture";

const baseEnvironment: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "test",
  MEILI_MASTER_KEY: "compose-test-master-key",
};

const localMongoEnvironment: NodeJS.ProcessEnv = {
  ...baseEnvironment,
  COMPOSE_PROFILES: "local-mongo",
  MONGO_ROOT_PASSWORD: "compose-test-password",
  MONGODB_APP_USERNAME: "compose_app",
  MONGODB_APP_PASSWORD: "compose-app-password",
};

const externalMongoEnvironment: NodeJS.ProcessEnv = {
  ...baseEnvironment,
  MONGODB_URI: "mongodb+srv://app:secret@cluster.example/reodite",
};

// Compose replaces COMPOSE_PROFILES with CLI profiles, so each mode names every profile it needs.
const appProfiles = ["--profile", "app", "--profile", "dev"];
const localAppProfiles = [...appProfiles, "--profile", "local-mongo"];

describe.skipIf(!composeAvailable)("MongoDB Compose modes", () => {
  it("connects app containers to the local MongoDB app account", () => {
    withComposeEnvironment(localMongoEnvironment, ["docker-compose.yml"], (compose) => {
      const services = JSON.parse(compose([...localAppProfiles, "config", "--format", "json"])).services;
      const expectedUri =
        "mongodb://compose_app:compose-app-password@mongo:27017/reodite?authSource=reodite&replicaSet=rs0";

      expect(services.app.environment.MONGODB_URI).toBe(expectedUri);
      expect(services.dev.environment.MONGODB_URI).toBe(expectedUri);
      expect(services.app.depends_on).toHaveProperty("mongo");
      expect(services.mongo.profiles).toEqual(["local-mongo"]);
    });
  });

  it("uses the external URI and leaves out the local database container", () => {
    withComposeEnvironment(externalMongoEnvironment, ["docker-compose.yml"], (compose) => {
      const services = JSON.parse(compose([...appProfiles, "config", "--format", "json"])).services;

      expect(Object.keys(services).sort()).toEqual(["app", "dev", "meilisearch"]);
      expect(services.app.environment.MONGODB_URI).toBe(externalMongoEnvironment.MONGODB_URI);
      expect(services.dev.environment.MONGODB_URI).toBe(externalMongoEnvironment.MONGODB_URI);
      expect(services.app.depends_on).toHaveProperty("mongo");
    });
  });

  it("starts only local infrastructure unless a service profile is requested", () => {
    withComposeEnvironment(localMongoEnvironment, ["docker-compose.yml"], (compose) => {
      expect(compose(["config", "--services"]).trim().split("\n").sort()).toEqual(["meilisearch", "mongo"]);
    });
    withComposeEnvironment(externalMongoEnvironment, ["docker-compose.yml"], (compose) => {
      expect(compose(["config", "--services"]).trim()).toBe("meilisearch");
    });
  });

  it("resolves default and overridden local host ports", () => {
    withComposeEnvironment(localMongoEnvironment, ["docker-compose.yml"], (compose) => {
      const defaults = JSON.parse(compose(["config", "--format", "json"])).services;
      const overridden = JSON.parse(
        compose(["config", "--format", "json"], {
          MONGODB_PORT: "12717",
          MEILISEARCH_PORT: "17700",
        }),
      ).services;
      const bindings = (ports: { host_ip: string; published: string; target: number }[]) =>
        ports.map(({ host_ip, published, target }) => ({ host_ip, published, target }));

      expect(bindings(defaults.mongo.ports)).toContainEqual({
        host_ip: "127.0.0.1",
        published: "27017",
        target: 27017,
      });
      expect(bindings(defaults.meilisearch.ports)).toContainEqual({
        host_ip: "127.0.0.1",
        published: "7700",
        target: 7700,
      });
      expect(bindings(overridden.mongo.ports)).toContainEqual({
        host_ip: "127.0.0.1",
        published: "12717",
        target: 27017,
      });
      expect(bindings(overridden.meilisearch.ports)).toContainEqual({
        host_ip: "127.0.0.1",
        published: "17700",
        target: 7700,
      });
    });
  });
});
