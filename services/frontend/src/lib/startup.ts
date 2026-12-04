import { loadConfig } from "./config";

export function guardStartup(): void {
  try {
    loadConfig(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
