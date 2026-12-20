import { createInterface } from "node:readline";

export function assertPrivateTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run this setup command in a private interactive terminal.");
  }
}

export function promptLine(label) {
  assertPrivateTerminal();
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    readline.question(label, (answer) => {
      readline.close();
      resolve(answer);
    });
  });
}

export function promptHidden(label) {
  assertPrivateTerminal();
  return new Promise((resolve, reject) => {
    let value = "";
    let finished = false;
    const wasRaw = process.stdin.isRaw;

    const finish = (error) => {
      if (finished) return;
      finished = true;
      process.stdin.off("data", onData);
      process.stdin.setRawMode(wasRaw);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === "\u0003" || character === "\u0004") {
          finish(new Error("Operation cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\u007f" || character === "\b") {
          const characters = Array.from(value);
          if (characters.length) {
            characters.pop();
            value = characters.join("");
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (!/[\u0000-\u001f\u007f]/.test(character)) {
          value += character;
          process.stdout.write("*");
        }
      }
    };

    process.stdout.write(label);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}
