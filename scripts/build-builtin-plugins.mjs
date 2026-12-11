import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const builtinRoot = join(projectRoot, "plugins", "builtin");

const entries = await readdir(builtinRoot, { withFileTypes: true });
const pluginDirectories = entries
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

if (pluginDirectories.length === 0) {
  console.error("没有找到内置插件包。");
  process.exit(1);
}

for (const pluginId of pluginDirectories) {
  const directory = join(builtinRoot, pluginId);
  const manifest = JSON.parse(
    await readFile(join(directory, "manifest.json"), "utf8")
  );
  if (manifest.id !== pluginId) {
    console.error(
      `内置插件目录 ${pluginId} 与 manifest.id ${manifest.id} 不一致。`
    );
    process.exit(1);
  }
  const entry = typeof manifest.entry === "string" ? manifest.entry : "";
  if (!entry.endsWith(".mjs")) {
    console.error(`内置插件 ${pluginId} 的 entry 必须是 .mjs 文件。`);
    process.exit(1);
  }
  const sourcePath = join(directory, "src", "index.ts");
  const source = await readFile(sourcePath, "utf8");
  const output = stripTypeScriptTypes(source, { mode: "strip" });
  const outputPath = join(directory, ...entry.split("/"));
  await rm(join(directory, "dist"), { recursive: true, force: true });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, output, "utf8");
  console.log(`内置插件已构建：${pluginId} -> ${entry}`);
}
