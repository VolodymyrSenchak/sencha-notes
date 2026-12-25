// Builds the extension with Google Drive sync into build-dev/. It has its own extension id and Google project, so it
// can't touch the notes of the published extension. Normal builds don't include sync.
const { execSync } = require("child_process");
const { readFileSync, writeFileSync } = require("fs");
const { join } = require("path");
const esbuild = require("esbuild");

const root = join(__dirname, "..");
const out = join(root, "build-dev");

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
const manifest = { ...read(join(root, "public/manifest.json")), ...read(join(__dirname, "dev-manifest.json")) };
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("Ready: load build-dev/ in chrome://extensions");
