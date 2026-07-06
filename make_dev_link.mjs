import fs from "fs";
import path from "path";
import readline from "readline";

const pluginName = "anki2sy";

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
});

rl.question(
    "请输入思源笔记 plugins 目录的完整路径 (如 /Users/xxx/.siyuan/data/plugins): ",
    (answer) => {
        const pluginsDir = answer.trim();
        if (!fs.existsSync(pluginsDir)) {
            console.error(`目录不存在: ${pluginsDir}`);
            rl.close();
            return;
        }

        const targetDir = path.join(pluginsDir, pluginName);
        const devDir = path.resolve("./dev");

        if (!fs.existsSync(devDir)) {
            fs.mkdirSync(devDir, { recursive: true });
        }

        if (fs.existsSync(targetDir)) {
            console.log(`目标已存在: ${targetDir}`);
        } else {
            fs.symlinkSync(devDir, targetDir, "dir");
            console.log(`已创建符号链接: ${targetDir} -> ${devDir}`);
        }

        rl.close();
    }
);
