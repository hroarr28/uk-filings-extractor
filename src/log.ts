import fs from "node:fs";
import path from "node:path";

export interface Logger {
  info(message: string): void;
}

export function timestamp(d = new Date()): string {
  return d.toISOString();
}

/** Logger that prints to stdout and optionally appends timestamped lines to a file. */
export function createLogger(file?: string): Logger {
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });
  return {
    info(message: string) {
      const line = `[${timestamp()}] ${message}`;
      console.log(line);
      if (file) fs.appendFileSync(file, line + "\n");
    },
  };
}

export const silentLogger: Logger = { info: () => undefined };
