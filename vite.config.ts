import { resolve } from "path";
import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";
import livereload from "rollup-plugin-livereload";
import zipPack from "vite-plugin-zip-pack";
import fg from "fast-glob";

const env = process.env;
const isSrcmap = env.VITE_SOURCEMAP === "inline";
const isDev = env.NODE_ENV === "development";
const outputDir = isDev ? "dev" : "dist";

export default defineConfig({
    resolve: {
        alias: {
            "@": resolve(__dirname, "src"),
        },
    },

    plugins: [
        viteStaticCopy({
            targets: [
                { src: "./README*.md", dest: "./" },
                { src: "./plugin.json", dest: "./" },
                { src: "./icon.png", dest: "./" },
                { src: "./preview.png", dest: "./" },
            ],
        }),
    ],

    build: {
        outDir: outputDir,
        emptyOutDir: false,
        minify: !isDev,
        sourcemap: isSrcmap ? "inline" : false,

        lib: {
            entry: resolve(__dirname, "src/index.ts"),
            fileName: "index",
            formats: ["cjs"],
        },
        rollupOptions: {
            plugins: [
                ...(isDev
                    ? [
                          livereload(outputDir),
                          {
                              name: "watch-external",
                              async buildStart() {
                                  const files = await fg([
                                      "./README*.md",
                                      "./plugin.json",
                                  ]);
                                  for (let file of files) {
                                      this.addWatchFile(file);
                                  }
                              },
                          },
                      ]
                    : [
                          zipPack({
                              inDir: "./dist",
                              outDir: "./",
                              outFileName: "package.zip",
                          }),
                      ]),
            ],
            external: ["siyuan", "process"],
            output: {
                entryFileNames: "[name].js",
                assetFileNames: (assetInfo) => {
                    if (assetInfo.name === "style.css") {
                        return "index.css";
                    }
                    return assetInfo.name;
                },
            },
        },
    },
});
