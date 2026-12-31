import { loadConfig } from "./config";

export function guardStartup(): void {
  try {
    const config = loadConfig(process.env);
    // The sign-in is built, but adding a patient still writes to the dev users file. PR 5 of docs/cognito-plan.md removes this.
    if (config.AUTH_MODE === "cognito") throw new Error("Invalid settings. AUTH_MODE=cognito is not supported yet");
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
