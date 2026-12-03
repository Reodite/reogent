import { randomUUID } from "node:crypto";
import { docker, removeContainer, waitForMongo, waitForPrimary } from "./docker";

export interface TestMongoContainer {
  name: string;
  uri: string;
}

export async function startTestMongo(): Promise<TestMongoContainer> {
  const name = `reodite-mongo-test-${process.pid}-${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  const image = process.env.MONGO_TEST_IMAGE ?? "mongo:8";

  try {
    docker([
      "run",
      "--detach",
      "--rm",
      "--name",
      name,
      "--publish",
      "127.0.0.1::27017",
      image,
      "mongod",
      "--replSet",
      "rs0",
      "--bind_ip_all",
    ]);
    await waitForMongo(name);
    const port = docker(["port", name, "27017/tcp"]).split(":").at(-1)?.trim();
    if (!port || !/^\d+$/.test(port)) throw new Error("Could not find MongoDB test container port");
    docker([
      "exec",
      name,
      "mongosh",
      "--quiet",
      "--eval",
      'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})',
    ]);
    await waitForPrimary(name);
    docker([
      "exec",
      name,
      "mongosh",
      "--quiet",
      "--eval",
      `db.getSiblingDB("reodite_test").createUser({user:"integration",pwd:${JSON.stringify(password)},roles:[{role:"readWrite",db:"reodite_test"},{role:"dbAdmin",db:"reodite_test"}]})`,
    ]);
    return {
      name,
      uri: `mongodb://integration:${encodeURIComponent(password)}@127.0.0.1:${port}/reodite_test?authSource=reodite_test&directConnection=true&replicaSet=rs0`,
    };
  } catch (error) {
    try {
      removeContainer(name);
    } catch {
      // Preserve the startup error if Docker already removed the container.
    }
    throw error;
  }
}
