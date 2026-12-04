import { describe, expect, it } from "vitest";
import {
  composeAvailable,
  composeOnlyEnvironment,
  externalMongoEnvironment,
  withComposeEnvironment,
} from "./compose-fixture";

const localMongoEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  MONGO_ROOT_PASSWORD: "compose-test-password",
  MEILI_MASTER_KEY: "compose-test-master-key",
};
delete localMongoEnvironment.MONGODB_PORT;
delete localMongoEnvironment.MEILISEARCH_PORT;

describe.skipIf(!composeAvailable)("MongoDB Compose modes", () => {
  it("uses authenticated credentials for local app and dev containers", () => {
    withComposeEnvironment(
      {
        ...localMongoEnvironment,
        MONGODB_APP_USERNAME: "compose_app",
        MONGODB_APP_PASSWORD: "compose-app-password",
        MONGODB_URI: "mongodb://ignored-with-local-auth@localhost:27017/reodite",
      },
      ["docker-compose.yml", "docker-compose.local.yml"],
      (compose) => {
        const services = JSON.parse(
          compose(["--profile", "local-mongo", "--profile", "dev", "config", "--format", "json"]),
        ).services;
        const expectedUri =
          "mongodb://compose_app:compose-app-password@mongo:27017/reodite?authSource=reodite&replicaSet=rs0";

        expect(services.app.environment.MONGODB_URI).toBe(expectedUri);
        expect(services.dev.environment.MONGODB_URI).toBe(expectedUri);
      },
    );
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

  it("uses the external URI and excludes local Mongo and backup services", () => {
    withComposeEnvironment(
      externalMongoEnvironment,
      ["docker-compose.yml", "docker-compose.external.yml"],
      (compose) => {
        const services = JSON.parse(compose(["config", "--format", "json"])).services;
        const opsServices = compose(["--profile", "ops", "config", "--services"]).trim().split("\n").sort();

        expect(Object.keys(services).sort()).toEqual(["app", "meilisearch"]);
        expect(services.app.depends_on).not.toHaveProperty("mongo");
        expect(services.app.environment.MONGODB_URI).toBe(externalMongoEnvironment.MONGODB_URI);
        expect(services.app.environment.MONGODB_APP_PASSWORD).toBe("");
        expect(opsServices).toEqual(["app", "meilisearch"]);
      },
    );
  });

  it("requires credentials when local Mongo is enabled", () => {
    withComposeEnvironment(composeOnlyEnvironment, ["docker-compose.yml", "docker-compose.local.yml"], (compose) => {
      expect(() => compose(["--profile", "local-mongo", "config", "--format", "json"])).toThrow(
        /MONGO_ROOT_PASSWORD|MONGODB_APP_USERNAME|MONGODB_APP_PASSWORD/,
      );
    });
  });
});
