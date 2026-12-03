export const MONGO_SETUP_KEYS = [
  "MONGODB_URI",
  "MONGO_ROOT_USERNAME",
  "MONGO_ROOT_PASSWORD",
  "MONGODB_APP_USERNAME",
  "MONGODB_APP_PASSWORD",
] as const;

export interface MongoCredentials {
  mongoUri: string;
  rootUsername: string;
  rootPassword: string;
  appUsername: string;
  appPassword: string;
}

export function validateMongoCredentials(credentials: MongoCredentials): void {
  validateMongoCredential("Mongo root username", credentials.rootUsername);
  validateMongoCredential("Mongo root password", credentials.rootPassword);
  validateMongoCredential("Mongo app username", credentials.appUsername);
  validateMongoCredential("Mongo app password", credentials.appPassword);
  if (credentials.rootUsername === credentials.appUsername) {
    throw new Error("Mongo root and app usernames must differ");
  }
  if (credentials.rootPassword === credentials.appPassword) {
    throw new Error("Mongo root and app passwords must differ");
  }
}

export function validateMongoCredential(label: string, value: string): void {
  const password = label.toLowerCase().includes("password");
  const minimumLength = password ? 16 : 1;
  if (value.length < minimumLength || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    const lengthRule = password ? "16-128 characters" : "1-128 characters";
    throw new Error(`${label} must be ${lengthRule} and use only letters, numbers, hyphens, and underscores`);
  }
}

export function mongoVolumeName(projectName: string): string {
  return `${projectName.toLowerCase().replace(/[^a-z0-9_-]/g, "")}_mongodata`;
}

export function updateMongoEnv(content: string, credentials: MongoCredentials): string {
  validateMongoCredentials(credentials);
  const lines = content.replace(/\r?\n+$/, "").split(/\r?\n/);
  const values: Record<(typeof MONGO_SETUP_KEYS)[number], string> = {
    MONGODB_URI: credentials.mongoUri,
    MONGO_ROOT_USERNAME: credentials.rootUsername,
    MONGO_ROOT_PASSWORD: credentials.rootPassword,
    MONGODB_APP_USERNAME: credentials.appUsername,
    MONGODB_APP_PASSWORD: credentials.appPassword,
  };
  for (const key of MONGO_SETUP_KEYS) {
    const value = values[key];
    const index = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (index === -1) lines.push(`${key}=${value}`);
    else lines[index] = `${key}=${value}`;
  }
  return `${lines.join("\n")}\n`;
}
