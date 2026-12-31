// Copies the product contracts into the harness: Hardhat does not import from outside its project folder.
import { cpSync, rmSync } from "node:fs";

const from = new URL("../../contracts/", import.meta.url);
const to = new URL("./contracts/generated/", import.meta.url);
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true, filter: (path) => !/[\\/](prototypes|config)([\\/]|$)/.test(path) });
