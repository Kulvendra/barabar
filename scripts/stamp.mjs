// Writes public/version.json before each deploy. Open tabs compare it with the version
// they started with and offer a reload when it changes.
import fs from "node:fs";
fs.writeFileSync(new URL("../public/version.json", import.meta.url), JSON.stringify({ v: new Date().toISOString() }) + "\n");
