// Builds the extension with Google Drive sync: for the store into build/, or with --dev into build-dev/. The
// development build has its own extension id and Google project, so it can't touch the published extension's notes.
const { execSync } = require("child_process");
const { readFileSync, writeFileSync } = require("fs");
const { join } = require("path");
const esbuild = require("esbuild");

const dev = process.argv.includes("--dev");
const root = join(__dirname, "..");
const folder = dev ? "build-dev" : "build";
const out = join(root, folder);

execSync("npx react-scripts build", {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, REACT_APP_MODE: "EXTENSION", BUILD_PATH: out },
});

// Create React App can't bundle a second entry point. Replaces the background.js copied from public/.
esbuild.buildSync({
  entryPoints: [join(root, "src/background/index.ts")],
  outfile: join(out, "background.js"),
  bundle: true,
  minify: true,
  target: "chrome120",
});

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = {
  ...read(join(root, "public/manifest.json")),
  ...read(join(__dirname, "sync-manifest.json")),
  ...read(join(__dirname, dev ? "dev-manifest.json" : "release-manifest.json")),
};
// The store refuses longer ones.
if (manifest.description.length > 132) throw new Error("The description is longer than 132 characters");
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));

console.log(`Ready: ${manifest.name} ${manifest.version} in ${folder}/`);
