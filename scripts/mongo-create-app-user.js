if (!process.env.MONGODB_APP_USERNAME || !process.env.MONGODB_APP_PASSWORD) {
  throw new Error("MONGODB_APP_USERNAME and MONGODB_APP_PASSWORD are required");
}

db.createUser({
  user: process.env.MONGODB_APP_USERNAME,
  pwd: process.env.MONGODB_APP_PASSWORD,
  roles: [{ role: "readWrite", db: "reodite" }],
});
