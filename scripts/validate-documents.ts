import { dataStore } from "../src/server/data";
import { readDocuments } from "../src/server/modules/documents";

async function validate() {
  if (process.argv.length > 2) throw new Error("Document validation does not accept arguments");
  let documents = 0;
  const hosts = new Set<string>();
  for await (const { doc } of readDocuments(dataStore())) {
    documents++;
    hosts.add(doc.hostname);
  }
  console.log(JSON.stringify({ hosts: hosts.size, documents }, null, 2));
}

validate().catch((error) => {
  console.error("Document validation failed:", error);
  process.exitCode = 1;
});
